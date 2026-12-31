import { describe, it, expect } from "vitest";
import {
  queryTerms,
  buildTsQuery,
  identifierTerms,
  hasExactTokenHit,
  keywordOverlap,
  isRelevantChunk,
  reciprocalRankFusion,
} from "../src/lib/retrieval";

describe("query terms", () => {
  it("keeps the meaningful words and drops stopwords", () => {
    expect(queryTerms("What accuracy did the classifier achieve?")).toEqual(["accuracy", "classifier", "achieve"]);
  });

  it("builds an OR query for Postgres full-text search", () => {
    expect(buildTsQuery("What accuracy did the classifier achieve?")).toBe("accuracy | classifier | achieve");
  });

  it("returns null when nothing searchable is left", () => {
    expect(buildTsQuery("What is the?")).toBeNull();
    expect(buildTsQuery("???")).toBeNull();
  });

  it("can never produce tsquery syntax characters", () => {
    const q = buildTsQuery("x'); DROP TABLE \"Document\"; -- & | ! ( ) : *") as string;
    expect(/^[a-z0-9 |]+$/.test(q)).toBe(true);
  });

  it("removes repeated words", () => {
    expect(queryTerms("invoice invoice Invoice total")).toEqual(["invoice", "total"]);
  });
});

describe("identifiers and exact hits", () => {
  it("finds tokens containing digits", () => {
    expect(identifierTerms("Where is invoice INV-5521 and the amount 1,250?")).toEqual(["inv-5521", "1,250"]);
  });

  it("detects a literal ID in a passage, ignoring case", () => {
    expect(hasExactTokenHit("status of INV-5521?", "Payment for inv-5521 was received on 3 May.")).toBe(true);
    expect(hasExactTokenHit("status of INV-5521?", "Payment for INV-5522 was received.")).toBe(false);
    expect(hasExactTokenHit("what is the status?", "anything 5521")).toBe(false);
  });

  it("counts shared words with word-prefix matching", () => {
    expect(keywordOverlap("termination clause notice", "The termination of this agreement requires notice.")).toBe(2);
    expect(keywordOverlap("invoice", "Invoices are due in 30 days")).toBe(1);
  });
});

describe("isRelevantChunk", () => {
  const far = 0.95;
  it("accepts close passages", () => {
    expect(isRelevantChunk("anything", { distance: 0.4, content: "unrelated" }, 0.8)).toBe(true);
  });

  it("accepts a far passage that contains the exact ID", () => {
    expect(isRelevantChunk("INV-5521 total", { distance: far, content: "Invoice INV-5521 total 900" }, 0.8)).toBe(true);
  });

  it("accepts a far passage sharing at least two question words", () => {
    expect(isRelevantChunk("termination notice period", { distance: far, content: "termination requires 30 days notice" }, 0.8)).toBe(true);
  });

  it("rejects a far passage sharing only one common word", () => {
    expect(isRelevantChunk("What is the capital of France?", { distance: far, content: "The company raised capital in 2019." }, 0.8)).toBe(false);
  });

  it("accepts a one-word question when the word appears", () => {
    expect(isRelevantChunk("indemnity?", { distance: far, content: "The indemnity clause applies." }, 0.8)).toBe(true);
  });
});

describe("reciprocalRankFusion", () => {
  const item = (id: string) => ({ id });

  it("ranks items found by both lists above items found by one", () => {
    const fused = reciprocalRankFusion([[item("a"), item("b"), item("c")], [item("c"), item("a")]]);
    expect(fused.map((x) => x.id)).toEqual(["a", "c", "b"]);
  });

  it("lets a keyword-only hit reach the top when semantic search misses it", () => {
    const semantic = [item("x"), item("y"), item("z"), item("w")];
    const keyword = [item("exact-id-chunk")];
    const fused = reciprocalRankFusion([semantic, keyword]);
    expect(fused.slice(0, 2).map((r) => r.id)).toEqual(["x", "exact-id-chunk"]);
  });

  it("adds the standard 1/(60+rank) scores", () => {
    const fused = reciprocalRankFusion([[item("a")], [item("a")]]);
    expect(Math.abs(fused[0].rrfScore - 2 / 61) < 1e-12).toBe(true);
  });

  it("handles empty input", () => {
    expect(reciprocalRankFusion([[], []])).toEqual([]);
  });
});
