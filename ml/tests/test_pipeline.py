"""Tests for the classifier pipeline in ml/. Plain `unittest`, so they run with
either `python -m unittest discover -s ml/tests` or `pytest ml/tests`, and only
need numpy, pandas, scikit-learn and joblib (no torch, no web framework).

What they protect:
  * the text-cleaning step used by both training and serving,
  * the bundled dataset: its labels must match the ones the Next.js app knows
    (src/lib/classifier/labels.ts), or predictions would show up as unknown types,
  * training + prediction end to end on the baseline model.
"""
import csv
import re
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from ml.preprocessing.clean import clean_text  # noqa: E402

DATASET = ROOT / "ml" / "data" / "sample_dataset.csv"
LABELS_TS = ROOT / "src" / "lib" / "classifier" / "labels.ts"


def labels_known_to_the_app() -> set:
    """The class names listed in DOCUMENT_CLASSES in labels.ts (the app's source of truth)."""
    source = LABELS_TS.read_text(encoding="utf-8")
    block = re.search(r"DOCUMENT_CLASSES\s*=\s*\[(.*?)\]\s*as const", source, re.S)
    assert block, "could not find DOCUMENT_CLASSES in labels.ts"
    return set(re.findall(r'"([a-z_]+)"', block.group(1)))


def run_python(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, *args], cwd=ROOT, capture_output=True, text=True, timeout=300
    )


class CleanTextTests(unittest.TestCase):
    def test_collapses_whitespace(self):
        self.assertEqual(clean_text("  Invoice \n\n  total:\t 100  "), "Invoice total: 100")

    def test_removes_control_and_non_ascii_characters(self):
        self.assertEqual(clean_text("a\x00b\x07c \u00e9"), "a b c")

    def test_non_string_input_becomes_empty(self):
        self.assertEqual(clean_text(None), "")  # type: ignore[arg-type]
        self.assertEqual(clean_text(123), "")  # type: ignore[arg-type]


class DatasetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with DATASET.open(newline="", encoding="utf-8") as f:
            cls.rows = list(csv.DictReader(f))

    def test_has_the_expected_columns(self):
        self.assertEqual(set(self.rows[0].keys()), {"text", "label"})

    def test_labels_match_the_ones_the_app_knows(self):
        self.assertEqual({r["label"] for r in self.rows}, labels_known_to_the_app())

    def test_every_class_has_enough_examples(self):
        counts = Counter(r["label"] for r in self.rows)
        for label, count in counts.items():
            self.assertGreaterEqual(count, 8, f"{label} has only {count} examples")

    def test_no_empty_text(self):
        self.assertTrue(all(r["text"].strip() for r in self.rows))


class TrainAndPredictTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.model_dir = str(Path(cls.tmp.name) / "tfidf_baseline")
        cls.train = run_python(
            "ml/training/train_tfidf_baseline.py", "--data", str(DATASET), "--out", cls.model_dir
        )

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_training_succeeds_with_reasonable_accuracy(self):
        self.assertEqual(self.train.returncode, 0, self.train.stderr)
        accuracy = float(re.search(r"Accuracy:\s*([0-9.]+)", self.train.stdout).group(1))
        # Tiny bundled dataset: a loose floor that still catches a broken pipeline.
        self.assertGreaterEqual(accuracy, 0.6)
        self.assertTrue((Path(self.model_dir)).exists())

    def predict(self, text: str) -> str:
        result = run_python("ml/inference/predict.py", "--model", self.model_dir, "--text", text)
        self.assertEqual(result.returncode, 0, result.stderr)
        return re.search(r"Predicted class:\s*(\w+)", result.stdout).group(1)

    def test_recognises_an_invoice(self):
        text = "Invoice number INV-5521 total amount due 4,300 rupees payable within 30 days remit payment"
        self.assertEqual(self.predict(text), "invoice")

    def test_recognises_a_research_paper(self):
        text = "Phishing URL detection using random forest, abstract, methodology and results on the dataset"
        self.assertEqual(self.predict(text), "research_paper")

    def test_evaluation_script_runs_on_the_trained_model(self):
        result = run_python(
            "ml/evaluation/evaluate.py", "--model", self.model_dir, "--data", str(DATASET)
        )
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
