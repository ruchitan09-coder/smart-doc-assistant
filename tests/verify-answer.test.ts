import { describe, it, expect } from "vitest";
import { verifyAnswer, significantNumbers, hasIssues } from "../src/lib/verify-answer";

const ctx = ["The classifier achieved 96.2 percent accuracy on 11,000 URLs. Training took 3 hours.", "The report is dated 2026 and has 29 pages."];

describe("citation integrity", () => {
  it("flags citations to sources that were never provided", () => {
    const v = verifyAnswer({ answer: "A [Source 1] and B [Source 5].", question: "q", contexts: ctx });
    expect(v.invalidCitations).toEqual([5]);
  });

  it("understands full-width brackets", () => {
    const v = verifyAnswer({ answer: "See 【Source9】.", question: "q", contexts: ctx });
    expect(v.invalidCitations).toEqual([9]);
  });

  it("accepts valid citations", () => {
    const v = verifyAnswer({ answer: "Fine [Source 1][Source 2].", question: "q", contexts: ctx });
    expect(v.invalidCitations).toEqual([]);
  });
});

describe("number grounding", () => {
  it("accepts figures that appear in the passages, whatever the formatting", () => {
    const v = verifyAnswer({ answer: "It reached 96.2% accuracy on 11,000 URLs [Source 1].", question: "accuracy?", contexts: ctx });
    expect(v.ungroundedNumbers).toEqual([]);
    expect(v.checkedNumbers).toBe(2);
  });

  it("flags a figure that is not in the passages", () => {
    const v = verifyAnswer({ answer: "Accuracy was 97.5% [Source 1].", question: "accuracy?", contexts: ctx });
    expect(v.ungroundedNumbers).toEqual(["97.5%"]);
    expect(hasIssues(v)).toBe(true);
  });

  it("does not match a figure inside a longer number", () => {
    const v = verifyAnswer({ answer: "It was 96.2 exactly.", question: "q", contexts: ["Value 1996.25 recorded"] });
    expect(v.ungroundedNumbers).toEqual(["96.2"]);
  });

  it("does not flag numbers the user typed in the question", () => {
    const v = verifyAnswer({ answer: "No evidence of 2024 results.", question: "Were there results in 2024?", contexts: ctx });
    expect(v.ungroundedNumbers).toEqual([]);
  });

  it("ignores page labels, list numbering and single digits", () => {
    const v = verifyAnswer({
      answer: "1. First point\n2. Second point\nSee page 12 and Section 14 [Source 1]. There are 5 items.",
      question: "q",
      contexts: ctx,
    });
    expect(v.checkedNumbers).toBe(0);
  });

  it("returns at most five ungrounded figures", () => {
    const v = verifyAnswer({ answer: "11 22 33 44 55 66 77", question: "q", contexts: ["nothing numeric"] });
    expect(v.ungroundedNumbers.length).toBe(5);
  });

  it("reports a clean answer as having no issues", () => {
    expect(hasIssues(verifyAnswer({ answer: "The report has 29 pages [Source 2].", question: "pages?", contexts: ctx }))).toBe(false);
  });
});

describe("significantNumbers", () => {
  it("normalises thousands separators and keeps percentages and decimals", () => {
    expect(significantNumbers("Paid 1,250 on 3 May, 12.5% rate, 7 items").sort()).toEqual(["12.5%", "1250"]);
  });
});
