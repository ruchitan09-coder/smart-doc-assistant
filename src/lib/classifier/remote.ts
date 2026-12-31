// Client for the real trained model: the FastAPI service in ml/service,
// running the DistilBERT (or TF-IDF baseline) model trained by
// ml/training/*.py. Only used when MODEL_API_URL is set -- otherwise the app
// falls back to the local in-process classifier (src/lib/classifier/local-model.ts).

export interface RemoteClassificationResult {
  label: string;
  confidence: number;
  scores: Record<string, number>;
  modelVersion: string;
}

export async function classifyRemote(text: string): Promise<RemoteClassificationResult | null> {
  const baseUrl = process.env.MODEL_API_URL;
  if (!baseUrl) return null;

  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      // Keep this bounded -- if the inference service is slow/down, we want
      // to fall back to the local classifier rather than hang the request.
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) return null;
    const data = await res.json();

    if (!data?.label || typeof data.confidence !== "number") return null;

    return {
      label: data.label,
      confidence: data.confidence,
      scores: data.scores ?? {},
      modelVersion: data.model_version ?? "remote-model",
    };
  } catch {
    // Network error, timeout, or service not deployed yet -- caller falls
    // back to the local classifier.
    return null;
  }
}

export type RemoteModelKind = "transformer" | "baseline" | "heuristic";

export interface RemoteHealth {
  /** MODEL_API_URL is set. */
  configured: boolean;
  /** The service answered /health just now. */
  online: boolean;
  modelKind?: RemoteModelKind;
  modelVersion?: string;
}

/**
 * Asks the Python service whether it is up and which model it is serving, so
 * the Custom Model page can show what is *actually* classifying documents
 * rather than just whether a URL is configured.
 */
export async function getRemoteHealth(): Promise<RemoteHealth> {
  const baseUrl = process.env.MODEL_API_URL;
  if (!baseUrl) return { configured: false, online: false };

  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/health`, {
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!res.ok) return { configured: true, online: false };
    const data = await res.json();
    const kind = data?.model_kind;
    return {
      configured: true,
      online: true,
      modelKind: kind === "transformer" || kind === "baseline" || kind === "heuristic" ? kind : undefined,
      modelVersion: typeof data?.model_version === "string" ? data.model_version : undefined,
    };
  } catch {
    return { configured: true, online: false };
  }
}

export function describeModelKind(kind: RemoteModelKind | undefined): string {
  switch (kind) {
    case "transformer":
      return "DistilBERT (fine-tuned)";
    case "baseline":
      return "TF-IDF + logistic regression";
    case "heuristic":
      return "Keyword rules (no model trained yet)";
    default:
      return "Python service";
  }
}
