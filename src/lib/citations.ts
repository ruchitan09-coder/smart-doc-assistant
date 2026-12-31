// The chat prompt labels each retrieved chunk "[Source N: ...]" and asks the
// model to cite the ones it used as "[Source N]". These helpers turn those
// citations back into the subset of chunks that actually supported the answer.

// Models sometimes write citations with full-width brackets and no space,
// e.g. "【Source1】", instead of "[Source 1]" -- both must be understood.
const OPEN = "[\\[【〔［]";
const CLOSE = "[\\]】〕］]";
const NOT_CLOSE = "[^\\]】〕］]";
const CITATION_GROUP = new RegExp(`${OPEN}${NOT_CLOSE}*Sources?${NOT_CLOSE}*${CLOSE}`, "gi");
const SOURCE_NUMBERS = /Sources?\s*(\d+(?:\s*,\s*\d+)*)/i;

/**
 * Returns the 1-based source numbers cited in the answer, e.g. [Source 2, 3].
 * Only the numbers right after the word "Source" count, so a citation such as
 * "[Source 1: report2.pdf, page 3]" cites source 1 only, not 2 or 3.
 */
export function extractCitedSourceNumbers(answer: string): Set<number> {
  const cited = new Set<number>();
  for (const group of answer.matchAll(CITATION_GROUP)) {
    const numbers = group[0].match(SOURCE_NUMBERS);
    if (!numbers) continue;
    for (const n of numbers[1].split(",")) cited.add(Number(n.trim()));
  }
  return cited;
}

/**
 * Keeps only the retrieved chunks the answer cited. By default, if the model
 * cited nothing (or cited numbers that don't exist), fall back to all
 * retrieved chunks so the user still sees where the answer could have come
 * from. Pass `fallbackToAll: false` when the retrieved chunks were only a
 * loose sample (nothing closely matched the question): then an answer that
 * cites nothing should show no sources at all.
 */
export function pickCitedSources<T>(
  answer: string,
  retrieved: T[],
  options: { fallbackToAll?: boolean } = {}
): T[] {
  const { fallbackToAll = true } = options;
  const cited = extractCitedSourceNumbers(answer);
  const picked = retrieved.filter((_, i) => cited.has(i + 1));
  if (picked.length > 0) return picked;
  return fallbackToAll ? retrieved : [];
}
