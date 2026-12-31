import { describe, it, expect } from "vitest";
import { extractCitedSourceNumbers, pickCitedSources } from "../src/lib/citations";

const chunks = ["c1", "c2", "c3", "c4"];

describe("extractCitedSourceNumbers", () => {
  it("finds single and adjacent citations", () => {
    const cited = extractCitedSourceNumbers("A claim [Source 1]. Another [Source 3][Source 4].");
    expect([...cited].sort()).toEqual([1, 3, 4]);
  });

  it("finds numbers inside a combined citation", () => {
    const cited = extractCitedSourceNumbers("Both agree [Source 2, 3].");
    expect([...cited].sort()).toEqual([2, 3]);
  });

  it("ignores brackets that are not source citations", () => {
    expect(extractCitedSourceNumbers("See [1] and [note 2].").size).toBe(0);
  });
});

describe("pickCitedSources", () => {
  it("keeps only the cited chunks, in retrieval order", () => {
    expect(pickCitedSources("x [Source 3] y [Source 1]", chunks)).toEqual(["c1", "c3"]);
  });

  it("falls back to all chunks when nothing is cited", () => {
    expect(pickCitedSources("no citations here", chunks)).toEqual(chunks);
  });

  it("falls back to all chunks when only unknown source numbers are cited", () => {
    expect(pickCitedSources("see [Source 9]", chunks)).toEqual(chunks);
  });
});

describe("citation styles seen in real answers", () => {
  it("understands full-width brackets with no space", () => {
    expect([...extractCitedSourceNumbers("No text found 【Source1】.")]).toEqual([1]);
    expect([...extractCitedSourceNumbers("A 【Source 2】 and B [Source3]")].sort()).toEqual([2, 3]);
  });

  it("counts only the numbers right after the word Source", () => {
    expect([...extractCitedSourceNumbers("See [Source 1: report2.pdf, page 3].")]).toEqual([1]);
    expect([...extractCitedSourceNumbers("Both [Source 2, 4].")].sort()).toEqual([2, 4]);
  });
});
