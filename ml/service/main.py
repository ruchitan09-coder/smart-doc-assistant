"""
Inference service for the custom-trained document classification model.
This is what MODEL_API_URL (see .env.example) should point at -- the Next.js
app calls POST /predict, matching src/lib/classifier/remote.ts.

Prefers a fine-tuned transformer model (ml/models/distilbert_classifier/final,
produced by ml/training/train_transformer.py) if present; otherwise falls
back to the TF-IDF + logistic regression baseline
(ml/models/tfidf_baseline, produced by ml/training/train_tfidf_baseline.py).
If neither has been trained yet, falls back further to a small built-in
keyword heuristic so the endpoint never 500s -- train a real model with the
scripts in ml/training/ to replace it.

Run locally (from the project root):
    pip install -r ml/service/requirements.txt
    python -m uvicorn ml.service.main:app --host 0.0.0.0 --port 8000
or simply:  npm run ml:serve

The model is loaded when the service starts, not on the first request, so the
first document classified after a restart is not slow (the Next.js app only
waits a few seconds for an answer before falling back to its built-in
classifier).

Then point the Next.js app at it:
    MODEL_API_URL="http://localhost:8000"
"""
import json
import re
import sys
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable, Dict, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from preprocessing.clean import clean_text  # noqa: E402

ML_ROOT = Path(__file__).resolve().parents[1]
TRANSFORMER_DIR = ML_ROOT / "models" / "distilbert_classifier"
BASELINE_DIR = ML_ROOT / "models" / "tfidf_baseline"

# Anything beyond this is cut off before classification. Document type is clear
# from the opening pages, and this keeps one huge request from tying up the service.
MAX_TEXT_CHARS = 20_000


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Load the model once at startup (see module docstring).
    get_model()
    yield


app = FastAPI(title="Document Classifier Inference Service", version="1.1", lifespan=lifespan)


class PredictRequest(BaseModel):
    text: str


class PredictResponse(BaseModel):
    label: str
    confidence: float
    scores: Dict[str, float]
    model_version: str


class LoadedModel:
    kind: str  # "transformer" | "baseline" | "heuristic"
    version: str
    predict_fn: Callable[[str], Dict[str, float]]


_model: Optional[LoadedModel] = None
_model_lock = threading.Lock()


def _try_load_transformer() -> Optional[LoadedModel]:
    final_dir = TRANSFORMER_DIR / "final"
    label_map_path = TRANSFORMER_DIR / "label_map.json"
    version_path = TRANSFORMER_DIR / "version.json"
    if not (final_dir.exists() and label_map_path.exists()):
        return None

    import torch
    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(final_dir)
    model = AutoModelForSequenceClassification.from_pretrained(final_dir)
    model.eval()
    label_map = json.loads(label_map_path.read_text())
    version = json.loads(version_path.read_text())["model_version"] if version_path.exists() else "transformer"

    def predict_fn(text: str) -> Dict[str, float]:
        inputs = tokenizer(text, return_tensors="pt", truncation=True, padding=True, max_length=256)
        with torch.no_grad():
            logits = model(**inputs).logits
            probs = torch.softmax(logits, dim=-1)[0].tolist()
        return {label_map[str(i)]: p for i, p in enumerate(probs)}

    loaded = LoadedModel()
    loaded.kind = "transformer"
    loaded.version = version
    loaded.predict_fn = predict_fn
    return loaded


def _try_load_baseline() -> Optional[LoadedModel]:
    if not (BASELINE_DIR / "model.joblib").exists():
        return None

    import joblib

    model = joblib.load(BASELINE_DIR / "model.joblib")
    vectorizer = joblib.load(BASELINE_DIR / "vectorizer.joblib")
    label_encoder = joblib.load(BASELINE_DIR / "label_encoder.joblib")
    version_path = BASELINE_DIR / "version.json"
    version = json.loads(version_path.read_text())["model_version"] if version_path.exists() else "tfidf-logreg-v1"

    def predict_fn(text: str) -> Dict[str, float]:
        vector = vectorizer.transform([text])
        probs = model.predict_proba(vector)[0]
        return {cls: float(p) for cls, p in zip(label_encoder.classes_, probs)}

    loaded = LoadedModel()
    loaded.kind = "baseline"
    loaded.version = version
    loaded.predict_fn = predict_fn
    return loaded


# Zero-dependency fallback so the service always responds even before any
# model has been trained -- makes it easy to stand the service up first and
# swap in a trained model later without changing MODEL_API_URL.
_KEYWORD_HINTS = {
    "invoice": ["invoice", "amount due", "bill to", "remit payment"],
    "contract": ["agreement", "hereinafter", "terms and conditions", "parties"],
    "research_paper": ["abstract", "methodology", "hypothesis", "literature review"],
    "resume": ["curriculum vitae", "work experience", "objective", "references available"],
    "report": ["executive summary", "quarterly report", "key performance", "findings"],
    "assignment": ["assignment", "homework", "due date", "rubric"],
    "policy": ["policy", "guidelines", "eligibility", "compliance"],
    "receipt": ["receipt", "subtotal", "change due", "thank you for your purchase"],
    "legal_document": ["plaintiff", "defendant", "affidavit", "power of attorney", "hereby ordered"],
    "business_document": ["meeting minutes", "memo", "purchase order", "business plan"],
}


def _heuristic_predict(text: str) -> Dict[str, float]:
    lowered = text.lower()
    raw_scores = {}
    for label, keywords in _KEYWORD_HINTS.items():
        hits = sum(1 for kw in keywords if kw in lowered)
        raw_scores[label] = hits

    total = sum(raw_scores.values())
    if total == 0:
        n = len(raw_scores)
        return {label: 1 / n for label in raw_scores}
    return {label: score / total for label, score in raw_scores.items()}


def get_model() -> LoadedModel:
    global _model
    if _model is not None:
        return _model

    # Requests are handled on several threads; without the lock two of them
    # arriving together before the model is loaded would each load it.
    with _model_lock:
        if _model is not None:
            return _model

        loaded = _try_load_transformer() or _try_load_baseline()
        if loaded is None:
            loaded = LoadedModel()
            loaded.kind = "heuristic"
            loaded.version = "keyword-heuristic-v0"
            loaded.predict_fn = _heuristic_predict
        _model = loaded

    return _model


@app.get("/")
def root():
    """A landing response: the bare address is what people open in a browser first."""
    model = get_model()
    return {
        "service": "Document classifier inference service",
        "model_kind": model.kind,  # "transformer" | "baseline" | "heuristic" (heuristic = nothing trained yet)
        "model_version": model.version,
        "endpoints": {
            "health": "GET /health",
            "interactive_docs": "GET /docs",
            "classify": 'POST /predict with {"text": "..."}',
        },
    }


@app.get("/health")
def health():
    model = get_model()
    return {
        "status": "ok",
        "model_kind": model.kind,  # "transformer" | "baseline" | "heuristic"
        "model_version": model.version,
    }


@app.post("/predict", response_model=PredictResponse)
def predict(request: PredictRequest):
    if not request.text or not request.text.strip():
        raise HTTPException(status_code=400, detail="text must not be empty")

    model = get_model()
    cleaned = clean_text(request.text[:MAX_TEXT_CHARS])
    scores = model.predict_fn(cleaned)
    best_label = max(scores, key=scores.get)

    return PredictResponse(
        label=best_label,
        confidence=scores[best_label],
        scores=scores,
        model_version=model.version,
    )
