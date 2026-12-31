import { describe, it, expect } from "vitest";
import { chunkText, chunkPages } from "../src/lib/chunk";

describe("chunkText", () => {
  it("returns no chunks for empty input", () => {
    expect(chunkText("")).toEqual([]);
    expect(chunkText("   ")).toEqual([]);
  });

  it("returns a single chunk when text is shorter than chunk size", () => {
    const chunks = chunkText("short text", 1000, 150);
    expect(chunks).toEqual(["short text"]);
  });

  it("splits long text into overlapping chunks", () => {
    const text = "a".repeat(2500);
    const chunks = chunkText(text, 1000, 150);
    expect(chunks.length).toBeGreaterThan(1);
    // Overlap: end of one chunk should reappear at the start of the next.
    expect(chunks[0].slice(-150)).toEqual(chunks[1].slice(0, 150));
  });

  it("does not emit a trailing chunk that is only overlap", () => {
    // 1000 chars with chunkSize 1000 fits in exactly one chunk.
    expect(chunkText("b".repeat(1000), 1000, 150)).toHaveLength(1);
    // 10 chars, size 5, overlap 2 -> windows start at 0, 3, 6 and stop at the end.
    expect(chunkText("abcdefghij", 5, 2)).toEqual(["abcde", "defgh", "ghij"]);
  });

  it("rejects overlap that is not smaller than chunk size", () => {
    expect(() => chunkText("hello world", 10, 10)).toThrow();
    expect(() => chunkText("hello world", 10, 25)).toThrow();
  });

  it("rejects non-positive or non-integer sizes and negative overlap", () => {
    expect(() => chunkText("hello", 0, 0)).toThrow();
    expect(() => chunkText("hello", -5, 0)).toThrow();
    expect(() => chunkText("hello", 10.5, 2)).toThrow();
    expect(() => chunkText("hello", 10, -1)).toThrow();
  });
});

describe("chunkPages", () => {
  it("keeps the page number on every chunk", () => {
    const chunks = chunkPages(
      [
        { pageNumber: 1, text: "first page text" },
        { pageNumber: 3, text: "c".repeat(25) },
      ],
      10,
      2
    );
    expect(chunks[0].pageNumber).toBe(1);
    expect(chunks.filter((c) => c.pageNumber === 1).length).toBeGreaterThan(0);
    expect(chunks.filter((c) => c.pageNumber === 3).length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.pageNumber === 1 || c.pageNumber === 3)).toBe(true);
  });

  it("never mixes text from two pages in one chunk", () => {
    const chunks = chunkPages(
      [
        { pageNumber: 1, text: "AAAA" },
        { pageNumber: 2, text: "BBBB" },
      ],
      100,
      10
    );
    expect(chunks).toEqual([
      { content: "AAAA", pageNumber: 1 },
      { content: "BBBB", pageNumber: 2 },
    ]);
  });

  it("skips blank pages", () => {
    const chunks = chunkPages([
      { pageNumber: 1, text: "   " },
      { pageNumber: 2, text: "real text" },
    ]);
    expect(chunks).toEqual([{ content: "real text", pageNumber: 2 }]);
  });

  it("validates options even when there are no pages", () => {
    expect(() => chunkPages([], 10, 10)).toThrow();
  });
});
