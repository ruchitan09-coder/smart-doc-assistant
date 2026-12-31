import { describe, it, expect } from "vitest";
import {
  parseChatStream,
  prettifyCitations,
  SOURCES_DELIMITER,
  FOLLOWUPS_DELIMITER,
} from "../src/lib/chat-stream";

const trailer = { conversationId: "c1", messageId: "m1", sources: [{ documentId: "d", fileName: "a.pdf", pageNumber: 2, excerpt: "x" }] };

describe("parseChatStream", () => {
  it("returns plain streamed text as the answer", () => {
    const r = parseChatStream("Hello wor");
    expect(r.answer).toBe("Hello wor");
    expect(r.trailer).toBeNull();
    expect(r.followUps).toBeNull();
  });

  it("never shows a half-received delimiter", () => {
    for (let n = 1; n < SOURCES_DELIMITER.length; n++) {
      expect(parseChatStream("Answer." + SOURCES_DELIMITER.slice(0, n)).answer).toBe("Answer.");
    }
  });

  it("parses sources and follow-ups once complete", () => {
    const full =
      "Answer [Source 1]." + SOURCES_DELIMITER + JSON.stringify(trailer) +
      FOLLOWUPS_DELIMITER + JSON.stringify({ followUps: ["Q1?", "Q2?"] });
    const r = parseChatStream(full);
    expect(r.answer).toBe("Answer [Source 1].");
    expect(r.trailer?.sources[0].fileName).toBe("a.pdf");
    expect(r.trailer?.conversationId).toBe("c1");
    expect(r.followUps).toEqual(["Q1?", "Q2?"]);
  });

  it("waits quietly while the JSON is still arriving", () => {
    const partial = "Answer." + SOURCES_DELIMITER + JSON.stringify(trailer).slice(0, 20);
    const r = parseChatStream(partial);
    expect(r.answer).toBe("Answer.");
    expect(r.trailer).toBeNull();
  });

  it("works when the follow-ups arrive without sources being parseable yet", () => {
    const r = parseChatStream("Hi!" + SOURCES_DELIMITER + JSON.stringify({ sources: [] }) + FOLLOWUPS_DELIMITER + '{"followUps":["A"');
    expect(r.trailer?.sources).toEqual([]);
    expect(r.followUps).toBeNull();
  });
});

describe("prettifyCitations", () => {
  it("shortens citation markers to their numbers", () => {
    expect(prettifyCitations("Yes [Source 1].")).toBe("Yes [1].");
    expect(prettifyCitations("Both [Source 2, 3] agree.")).toBe("Both [2, 3] agree.");
    expect(prettifyCitations("See [Source 1: report.pdf, page 3].")).toBe("See [1].");
    expect(prettifyCitations("A [Source 1][Source 4]")).toBe("A [1][4]");
  });

  it("leaves other brackets alone", () => {
    expect(prettifyCitations("Use [1] and [link](http://x.y) and [note]")).toBe("Use [1] and [link](http://x.y) and [note]");
  });
});

describe("prettifyCitations with full-width brackets", () => {
  it("cleans up the odd style the model sometimes uses", () => {
    expect(prettifyCitations("the excerpt shows a few characters 【Source1】.")).toBe("the excerpt shows a few characters [1].");
    expect(prettifyCitations("see 【Source 2, 3】")).toBe("see [2, 3]");
  });
});
