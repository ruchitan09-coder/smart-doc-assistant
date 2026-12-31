import { describe, it, expect } from "vitest";
import { chunkIsRelevant, firstRelevantRank, scoreRetriever, citationPrecision, type EvalCase } from "../src/lib/rag-metrics";

describe("relevance", () => {
  it("requires every needle, ignoring case and line breaks", () => {
    expect(chunkIsRelevant("Random\nForest reached 96.2 percent", ["random forest", "96.2"])).toBe(true);
    expect(chunkIsRelevant("Random Forest reached 95 percent", ["random forest", "96.2"])).toBe(false);
    expect(chunkIsRelevant("anything", [])).toBe(false);
  });

  it("finds the 1-based rank of the first relevant passage", () => {
    expect(firstRelevantRank([{ content: "a" }, { content: "has 96.2" }], ["96.2"])).toBe(2);
    expect(firstRelevantRank([{ content: "a" }], ["96.2"])).toBeNull();
  });
});

describe("scoreRetriever", () => {
  const cases: EvalCase[] = [
    { id: "id-lookup", documentFileName: "x.pdf", question: "status of INV-5521", mustContain: ["inv-5521"] },
    { id: "meaning", documentFileName: "x.pdf", question: "how was the model evaluated", mustContain: ["held-out"] },
  ];

  it("computes recall@k and MRR, and shows a keyword-aware retriever beating a dense-only one", async () => {
    const dense = async (c: EvalCase) =>
      c.id === "id-lookup"
        ? [{ content: "unrelated" }, { content: "also unrelated" }, { content: "nothing" }]
        : [{ content: "evaluated on a held-out test set" }];
    const hybrid = async (c: EvalCase) =>
      c.id === "id-lookup"
        ? [{ content: "unrelated" }, { content: "Invoice INV-5521 paid" }, { content: "nothing" }]
        : [{ content: "evaluated on a held-out test set" }];

    const d = await scoreRetriever(cases, dense, 3);
    const h = await scoreRetriever(cases, hybrid, 3);
    expect(d.recallAtK).toBe(0.5);
    expect(d.mrr).toBe(0.5);
    expect(h.recallAtK).toBe(1);
    expect(h.mrr).toBe(0.75);
    expect(h.perCase).toEqual([{ id: "id-lookup", rank: 2 }, { id: "meaning", rank: 1 }]);
  });

  it("only looks at the top k", async () => {
    const r = await scoreRetriever([cases[0]], async () => [{ content: "a" }, { content: "b" }, { content: "INV-5521" }], 2);
    expect(r.recallAtK).toBe(0);
  });
});

describe("citationPrecision", () => {
  it("is the share of cited passages that really hold the needed facts", () => {
    expect(citationPrecision([1, 3], [true, false, false])).toBe(0.5);
    expect(citationPrecision([2], [true, true])).toBe(1);
    expect(citationPrecision([], [true])).toBe(0);
    expect(citationPrecision([9], [true])).toBe(0);
  });
});
