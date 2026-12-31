// Retrieval-quality metrics for the evaluation harness (eval/). Pure functions,
// so the numbers they produce can be trusted and unit-tested; the harness
// itself only supplies real retrievers and real documents.

export interface EvalCase {
  /** Optional label for the report. */
  id?: string;
  /** The uploaded document the question is about (matched by file name). */
  documentFileName: string;
  question: string;
  /**
   * A retrieved passage counts as a correct hit when it contains ALL of these
   * strings (case-insensitive, whitespace-insensitive). Use a distinctive fact
   * from the passage that answers the question, e.g. ["96.2", "random forest"].
   */
  mustContain: string[];
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ");
}

export function chunkIsRelevant(content: string, mustContain: string[]): boolean {
  if (mustContain.length === 0) return false;
  const haystack = normalize(content);
  return mustContain.every((needle) => haystack.includes(normalize(needle)));
}

/** 1-based rank of the first relevant passage, or null if none is relevant. */
export function firstRelevantRank(chunks: Array<{ content: string }>, mustContain: string[]): number | null {
  const index = chunks.findIndex((c) => chunkIsRelevant(c.content, mustContain));
  return index === -1 ? null : index + 1;
}

export interface RetrieverScore {
  cases: number;
  k: number;
  /** Share of questions with a correct passage among the top k. */
  recallAtK: number;
  /** Mean of 1/rank of the first correct passage (0 when none was found in the top k). */
  mrr: number;
  perCase: Array<{ id: string; rank: number | null }>;
}

export async function scoreRetriever(
  cases: EvalCase[],
  retrieve: (testCase: EvalCase) => Promise<Array<{ content: string }>>,
  k: number
): Promise<RetrieverScore> {
  const perCase: RetrieverScore["perCase"] = [];
  let hits = 0;
  let reciprocalSum = 0;

  for (const [i, testCase] of cases.entries()) {
    const top = (await retrieve(testCase)).slice(0, k);
    const rank = firstRelevantRank(top, testCase.mustContain);
    perCase.push({ id: testCase.id ?? `case-${i + 1}`, rank });
    if (rank !== null) {
      hits += 1;
      reciprocalSum += 1 / rank;
    }
  }

  const n = Math.max(cases.length, 1);
  return { cases: cases.length, k, recallAtK: hits / n, mrr: reciprocalSum / n, perCase };
}

/** Share of cited passages that really contain the needed facts (answer-side precision). */
export function citationPrecision(citedNumbers: number[], relevantBySourceNumber: boolean[]): number {
  const valid = citedNumbers.filter((n) => n >= 1 && n <= relevantBySourceNumber.length);
  if (citedNumbers.length === 0) return 0;
  const correct = valid.filter((n) => relevantBySourceNumber[n - 1]).length;
  return correct / citedNumbers.length;
}
