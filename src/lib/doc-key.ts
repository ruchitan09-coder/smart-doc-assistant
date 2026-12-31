import { createHash } from "node:crypto";

/**
 * Bump this whenever the assistant's prompt or answer format changes. It is
 * part of every cache key, so answers stored under the old behaviour (for
 * example, before tables rendered properly) are never replayed.
 */
export const CACHE_VERSION = "2";

/**
 * Identifies "this exact set of documents in this exact state, answered the
 * current way". Order does not matter; changing any document's updatedAt
 * (re-processing, rename) or CACHE_VERSION changes the key.
 */
export function makeDocKey(docs: Array<{ id: string; updatedAt: Date | string | number }>): string {
  const parts = docs
    .map((d) => `${d.id}:${new Date(d.updatedAt).getTime()}`)
    .sort()
    .join("|");
  return createHash("sha256").update(`v${CACHE_VERSION}#${parts}`).digest("hex");
}
