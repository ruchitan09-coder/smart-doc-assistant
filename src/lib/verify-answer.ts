// Post-generation checks on an answer, before it is trusted. These are
// deterministic (no extra model call) and deliberately conservative:
//
//  1. Citation integrity -- every "[Source N]" must point at a passage that was
//     actually given to the model. A model can invent "[Source 7]" when only
//     four passages exist.
//  2. Number grounding -- figures that appear in the answer (amounts,
//     percentages, years, counts) must appear in the retrieved passages. A
//     figure that is nowhere in the sources is the most common kind of
//     hallucination in document Q&A, and the easiest to catch mechanically.
//
// The answer has already been streamed by the time this runs, so the result is
// shown to the user as a warning rather than silently rewriting the answer.

import { extractCitedSourceNumbers } from "./citations";

export interface Verification {
  /** Citation numbers that do not match any retrieved passage. */
  invalidCitations: number[];
  /** Figures in the answer that were not found in the retrieved passages (at most 5). */
  ungroundedNumbers: string[];
  /** How many figures were checked at all. */
  checkedNumbers: number;
}

const CITATION_MARKERS = /[\[【〔［]\s*Sources?[^\]】〕］]*[\]】〕］]/gi;
// "page 12", "Section 3", "Figure 2", "step 4": numbers that label something rather than state a fact.
const LABELLED_NUMBER =
  /\b(?:pages?|pp?\.?|sections?|figures?|fig\.?|tables?|slides?|chapters?|steps?|items?|points?|questions?|source)s?\s*#?\d+(?:\s*[-–,]\s*\d+)*/gi;
const LIST_NUMBERING = /^\s*\d+[.)]\s/gm;
const NUMBER = /\d[\d,]*(?:\.\d+)?%?/g;

function normalizeNumber(raw: string): string {
  return raw.replace(/,/g, "").replace(/\.$/, "");
}

/** Figures worth checking: at least two digits, or a decimal, or a percentage. */
export function significantNumbers(text: string): string[] {
  const cleaned = text.replace(CITATION_MARKERS, " ").replace(LABELLED_NUMBER, " ").replace(LIST_NUMBERING, " ");
  const found = new Set<string>();
  for (const match of cleaned.match(NUMBER) ?? []) {
    const n = normalizeNumber(match);
    const digits = n.replace(/\D/g, "");
    if (digits.length >= 2 || n.includes(".") || n.endsWith("%")) found.add(n);
  }
  return [...found];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function verifyAnswer(input: {
  answer: string;
  question: string;
  /** The passages that were given to the model, in "[Source N]" order. */
  contexts: string[];
}): Verification {
  const { answer, question, contexts } = input;

  const invalidCitations = [...extractCitedSourceNumbers(answer)]
    .filter((n) => n < 1 || n > contexts.length)
    .sort((a, b) => a - b);

  // Thousands separators are removed so "1,250" in the answer matches "1250" in a passage and vice versa.
  const contextText = contexts.join("\n").replace(/(\d),(?=\d{3}\b)/g, "$1");
  const inQuestion = new Set(significantNumbers(question));

  const toCheck = significantNumbers(answer).filter((n) => !inQuestion.has(n));
  const ungrounded: string[] = [];
  for (const n of toCheck) {
    const bare = n.replace(/%$/, "");
    const present = new RegExp(`(?<![\\d.])${escapeRegExp(bare)}(?!\\d)`).test(contextText);
    if (!present) ungrounded.push(n);
  }

  return {
    invalidCitations,
    ungroundedNumbers: ungrounded.slice(0, 5),
    checkedNumbers: toCheck.length,
  };
}

export function hasIssues(v: Verification): boolean {
  return v.invalidCitations.length > 0 || v.ungroundedNumbers.length > 0;
}
