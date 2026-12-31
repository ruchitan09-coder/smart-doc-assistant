// Optional second-stage reranking with a cross-encoder.
//
// First-stage retrieval (hybrid search) is fast but judges the question and a
// passage separately. A cross-encoder reads the question and the passage
// TOGETHER and scores how well the passage answers it, which is slower but
// noticeably more accurate -- so it is applied only to the ~12 candidates that
// first-stage retrieval returns, and the best few go to the language model.
//
// Runs locally in Node with transformers.js (the same library as the
// embeddings), so no API key is needed. Off by default because it downloads a
// ~25 MB model on first use and adds a little latency: enable it with
//     RERANKER=local
// It never breaks a chat: any failure (download blocked, timeout, ...) just
// keeps the first-stage order.

import { withTimeout } from "./timeout";

const MODEL_ID = "Xenova/ms-marco-MiniLM-L-6-v2";
const LOAD_TIMEOUT_MS = 30_000;
const SCORE_TIMEOUT_MS = 15_000;
const MAX_PASSAGE_CHARS = 1200;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loaded = { tokenizer: any; model: any };
let loading: Promise<Loaded> | null = null;

export function isRerankerEnabled(): boolean {
  return process.env.RERANKER === "local";
}

function load(): Promise<Loaded> {
  if (!loading) {
    loading = (async () => {
      const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import("@xenova/transformers");
      if (process.env.VERCEL) env.cacheDir = "/tmp/transformers-cache";
      const [tokenizer, model] = await Promise.all([
        AutoTokenizer.from_pretrained(MODEL_ID),
        AutoModelForSequenceClassification.from_pretrained(MODEL_ID),
      ]);
      return { tokenizer, model };
    })().catch((err) => {
      loading = null; // do not cache a failed load
      throw err;
    });
  }
  return loading;
}

/** Relevance scores (higher = better) for each passage, in the same order. */
async function scorePassages(query: string, passages: string[]): Promise<number[]> {
  const { tokenizer, model } = await withTimeout(load(), LOAD_TIMEOUT_MS, "Reranker model did not load in time");
  const features = tokenizer(new Array(passages.length).fill(query), {
    text_pair: passages.map((p) => p.slice(0, MAX_PASSAGE_CHARS)),
    padding: true,
    truncation: true,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const output: any = await withTimeout(Promise.resolve(model(features)), SCORE_TIMEOUT_MS, "Reranker took too long");
  const tensor = output?.logits ?? output;
  const scores = Array.from(tensor.data as ArrayLike<number>);
  if (scores.length !== passages.length) {
    throw new Error(`Reranker returned ${scores.length} scores for ${passages.length} passages`);
  }
  return scores;
}

/** Re-orders `chunks` by cross-encoder score and keeps the best `topN`. Falls back to the input order. */
export async function rerankChunks<T extends { content: string }>(
  query: string,
  chunks: T[],
  topN: number
): Promise<T[]> {
  if (!isRerankerEnabled() || chunks.length <= 1) return chunks.slice(0, topN);
  try {
    const scores = await scorePassages(query, chunks.map((c) => c.content));
    return chunks
      .map((chunk, i) => ({ chunk, score: scores[i], i }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, topN)
      .map((x) => x.chunk);
  } catch (err) {
    console.error("Reranker failed; keeping the first-stage order:", err instanceof Error ? err.message : err);
    return chunks.slice(0, topN);
  }
}
