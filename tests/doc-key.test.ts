import { describe, it, expect } from "vitest";
import { makeDocKey, CACHE_VERSION } from "../src/lib/doc-key";

const a = { id: "doc-a", updatedAt: "2026-10-01T10:00:00.000Z" };
const b = { id: "doc-b", updatedAt: "2026-10-02T10:00:00.000Z" };

describe("makeDocKey", () => {
  it("is stable and does not depend on the order of the documents", () => {
    expect(makeDocKey([a, b])).toBe(makeDocKey([b, a]));
    expect(makeDocKey([a, b])).toBe(makeDocKey([a, b]));
  });

  it("changes when a document changes, is added, or is removed", () => {
    const base = makeDocKey([a, b]);
    expect(makeDocKey([{ ...a, updatedAt: "2026-10-03T10:00:00.000Z" }, b]) === base).toBe(false);
    expect(makeDocKey([a]) === base).toBe(false);
    expect(makeDocKey([a, b, { id: "doc-c", updatedAt: a.updatedAt }]) === base).toBe(false);
  });

  it("accepts dates, strings and timestamps for the same moment", () => {
    const iso = "2026-10-01T10:00:00.000Z";
    expect(makeDocKey([{ id: "x", updatedAt: iso }])).toBe(makeDocKey([{ id: "x", updatedAt: new Date(iso) }]));
    expect(makeDocKey([{ id: "x", updatedAt: iso }])).toBe(makeDocKey([{ id: "x", updatedAt: Date.parse(iso) }]));
  });

  it("looks like a sha-256 hex digest and carries a cache version", () => {
    expect(/^[0-9a-f]{64}$/.test(makeDocKey([a]))).toBe(true);
    expect(CACHE_VERSION.length > 0).toBe(true);
  });
});
