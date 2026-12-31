# ml/ — custom document classifier (Python)

This folder is the **Python half** of the project: it trains a model that
recognises what *kind* of document was uploaded (invoice, contract, research
paper, resume, report, …) and serves it to the Next.js app over HTTP.

```
 upload ─► Next.js processes the file ─► READY
                      │
                      │  first ~N characters of the extracted text
                      ▼
        classifyAndStoreDocument()  (src/lib/classify-document.ts)
                      │
        MODEL_API_URL set and service answering?
           ├─ yes ─► POST /predict ──► ml/service (FastAPI)
           │                              └─ DistilBERT  ► else TF-IDF + LogReg ► else keyword rules
           └─ no  ─► built-in TypeScript classifier (src/lib/classifier)
                      │
                      ▼
          ModelPrediction row (class, confidence, scores, model version, source)
                      │
        ┌─────────────┼───────────────────────────────┐
        ▼             ▼                               ▼
  type badge on   Custom Model page            chat: the assistant is told the
  the document    (live service status,        document type, and the starter
  list + page     history, "classify again")   questions are tailored to it
```

So the model is not a side demo: its prediction shows up on every document and
changes how the chatbot introduces and questions that document.

If the Python service is stopped, nothing breaks — the app silently uses the
built-in classifier, and the Custom Model page says so.

## What is in here

| Path | What it does |
|---|---|
| `data/sample_dataset.csv` | Small labelled seed dataset (`text,label`), 10 classes |
| `preprocessing/clean.py` | Text cleaning shared by training and serving |
| `training/train_tfidf_baseline.py` | TF-IDF + logistic regression (fast, CPU, ~seconds) |
| `training/train_transformer.py` | Fine-tunes **DistilBERT** (needs `torch`/`transformers`, a few minutes) |
| `evaluation/evaluate.py` | Accuracy, per-class report, confusion matrix |
| `inference/predict.py` | Command-line prediction for quick checks |
| `service/main.py` | **FastAPI** service: `GET /health`, `POST /predict` |
| `service/Dockerfile` | Container image for deploying the service |

The service prefers DistilBERT if you trained it, otherwise the TF-IDF model,
otherwise a tiny keyword fallback so it never errors.

## Run it locally (Windows, from the project root)

Python 3.10–3.12 is recommended.

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1

npm run ml:install      # installs the training libraries (pandas, scikit-learn, ...) and the service (FastAPI)
npm run ml:train        # trains the TF-IDF model into ml/models/tfidf_baseline  (seconds)
npm run ml:serve        # starts the service on http://127.0.0.1:8000
```

The service loads its model when it starts, so **train first, then start the service** (or stop and
restart it after training). Check it in a browser: <http://127.0.0.1:8000/> or
<http://127.0.0.1:8000/health> should show `"model_kind": "baseline"`; `"heuristic"` means no model
has been trained yet and only simple keyword rules are running. Interactive docs are at
<http://127.0.0.1:8000/docs>.

`npm run ml:install` also installs PyTorch and Transformers, which are large and only needed for
DistilBERT. For the TF-IDF model alone this is enough:
`python -m pip install pandas numpy scikit-learn joblib fastapi "uvicorn[standard]" pydantic`.

Then, in your `.env`:

```
MODEL_API_URL="http://127.0.0.1:8000"
```

Restart `npm run dev`, upload a document, and open the **Custom Model** page: it
should say *Python service · TF-IDF + logistic regression* and show the version.

### Optional: DistilBERT

```powershell
python -m pip install -r ml/requirements.txt   # includes torch + transformers (large download)
npm run ml:train:bert                          # fine-tunes distilbert-base-uncased (CPU: a few minutes)
npm run ml:serve                               # now reports "model_kind": "transformer"
```

## Be honest about the data

The bundled dataset has only **8 examples per class (80 rows)**. That is enough
to demonstrate the pipeline end to end, but the accuracy numbers it produces are
not meaningful and confidence scores are low (often 0.2–0.4 even when the label
is right). For a stronger model, add real examples to a CSV with the columns
`text,label` (labels must be the 10 names in `src/lib/classifier/labels.ts`),
then retrain: `python ml/training/train_tfidf_baseline.py --data path/to/your.csv`.
A few hundred varied examples per class makes a visible difference.

## Deploying

The Next.js app can go on Vercel, but **this service cannot** (Vercel does not
run a long-lived Python process). Options: build the Docker image
(`docker build -f ml/service/Dockerfile -t doc-classifier .`) and run it on
Render, Fly.io, Railway or Google Cloud Run, or a Hugging Face Space. Train
first so `ml/models/` is inside the image, then set `MODEL_API_URL` in Vercel to
the public URL. If you skip this, the app simply keeps using the built-in
classifier.
