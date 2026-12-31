// Pure helpers for hybrid retrieval (no database or model access, so they are
// easy to test). The database parts live in src/lib/vector.ts.
//
// Why hybrid? Embedding (semantic) search finds passages that *mean* the same
// thing as the question, but it is weak on exact strings: invoice numbers,
// part codes, legal clause names, specific figures. Keyword (full-text)
// search is the opposite. Running both and merging the two ranked lists with
// Reciprocal Rank Fusion (RRF) gets the strengths of each.

export const RRF_K = 60; // the standard RRF constant; larger = flatter weighting of top ranks

const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can could did do does for from had has have how i if in into is it its of on or " +
    "our should so than that the their them then there these they this those to was we were what when where which who " +
    "whom why will with would you your about above after again all also any because before being below between both " +
    "during each few more most other over same some such only own too very just not no nor off out up down further once here s t"
  ).split(/\s+/)
);

/** Searchable words of a question: lowercase letters/digits, no stopwords, no repeats. */
export function queryTerms(question: string, max = 12): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of question.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (STOPWORDS.has(word)) continue;
    if (word.length < 2 && !/\d/.test(word)) continue;
    if (seen.has(word)) continue;
    seen.add(word);
    terms.push(word);
    if (terms.length >= max) break;
  }
  return terms;
}

/**
 * A Postgres tsquery that matches chunks containing ANY of the question's
 * terms ("a | b | c"), ranked by how many they contain. Terms are limited to
 * [a-z0-9], so user input can never produce a tsquery syntax error.
 * Returns null when the question has no searchable words.
 */
export function buildTsQuery(question: string): string | null {
  const terms = queryTerms(question);
  return terms.length > 0 ? terms.join(" | ") : null;
}

/** Tokens with a digit in them (IDs, codes, figures): "INV-5521", "1,250", "A4B7". */
export function identifierTerms(question: string): string[] {
  const out: string[] = [];
  for (const raw of question.split(/\s+/)) {
    const token = raw.replace(/^[^\w]+|[^\w]+$/g, "").toLowerCase();
    if (token.length >= 3 && /\d/.test(token)) out.push(token);
  }
  return out;
}

/** True when the passage literally contains an ID/figure that the question mentions. */
export function hasExactTokenHit(question: string, content: string): boolean {
  const ids = identifierTerms(question);
  if (ids.length === 0) return false;
  const haystack = content.toLowerCase();
  return ids.some((id) => haystack.includes(id));
}

/** How many of the question's distinct terms the passage contains (word-prefix match). */
export function keywordOverlap(question: string, content: string): number {
  const haystack = content.toLowerCase();
  return queryTerms(question).filter((term) => new RegExp(`\\b${term}`).test(haystack)).length;
}

/**
 * Should this passage count as a real match for the question?
 *  - semantically close enough, or
 *  - it literally contains an ID/figure from the question, or
 *  - it shares at least two of the question's words (one, for one-word questions).
 * A single shared common word is not enough: "capital" alone would otherwise
 * make a passage about financial capital look relevant to "capital of France".
 */
export function isRelevantChunk(
  question: string,
  chunk: { distance: number; content: string },
  maxDistance: number
): boolean {
  if (chunk.distance <= maxDistance) return true;
  if (hasExactTokenHit(question, chunk.content)) return true;
  const terms = queryTerms(question);
  if (terms.length === 0) return false;
  return keywordOverlap(question, chunk.content) >= Math.min(2, terms.length);
}

/**
 * Reciprocal Rank Fusion: score(item) = sum over lists of 1 / (k + rank), with
 * rank starting at 1. Items are matched by `id`; the first copy seen is kept.
 * Ties keep the order in which items first appeared.
 */
export function reciprocalRankFusion<T extends { id: string }>(
  rankedLists: T[][],
  k = RRF_K
): Array<T & { rrfScore: number }> {
  const merged = new Map<string, { item: T; score: number; order: number }>();
  let order = 0;
  for (const list of rankedLists) {
    list.forEach((item, index) => {
      const gain = 1 / (k + index + 1);
      const existing = merged.get(item.id);
      if (existing) existing.score += gain;
      else merged.set(item.id, { item, score: gain, order: order++ });
    });
  }
  return [...merged.values()]
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ item, score }) => ({ ...item, rrfScore: score }));
}
