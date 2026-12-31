import { describe, it, expect } from "vitest";
import { isBroadQuestion, isSmallTalk, looksLikeFollowUp } from "../src/lib/intent";

describe("isBroadQuestion", () => {
  it("treats every suggested prompt in the chat panel as broad", () => {
    for (const q of [
      "Summarize this document",
      "What are the key points?",
      "Explain this in simple language",
      "What are the important dates?",
      "List the action items",
      "What are the main conclusions?",
    ]) {
      expect(isBroadQuestion(q)).toBe(true);
    }
  });

  it("recognises other common overview requests", () => {
    expect(isBroadQuestion("What is this document about?")).toBe(true);
    expect(isBroadQuestion("give me a tl;dr")).toBe(true);
    expect(isBroadQuestion("Can you give an overview?")).toBe(true);
    expect(isBroadQuestion("summarise the report")).toBe(true);
  });

  it("keeps specific questions on normal semantic search", () => {
    expect(isBroadQuestion("What accuracy did the classifier achieve?")).toBe(false);
    expect(isBroadQuestion("Which algorithm was used?")).toBe(false);
    expect(isBroadQuestion("What is phishing?")).toBe(false);
    expect(isBroadQuestion("How do I bake a chocolate cake?")).toBe(false);
  });

  it("treats long questions as specific even if they contain a broad word", () => {
    expect(
      isBroadQuestion(
        "What conclusion did the authors draw about the accuracy of the random forest model on the test set?"
      )
    ).toBe(false);
  });

  it("handles empty input", () => {
    expect(isBroadQuestion("")).toBe(false);
    expect(isBroadQuestion("   ")).toBe(false);
  });
});


describe("isSmallTalk", () => {
  it("recognises greetings, thanks and questions about the assistant", () => {
    for (const q of [
      "hi", "Hello!", "hey there", "good morning", "thanks", "thank you so much", "ok", "cool",
      "bye", "who are you?", "what can you do?", "How are you?", "help",
    ]) {
      expect(isSmallTalk(q)).toBe(true);
    }
  });

  it("does not treat document questions as small talk", () => {
    for (const q of [
      "What is the total amount due?",
      "Summarize this document",
      "Which algorithm was used?",
      "hi, what accuracy did the model achieve on the test set?",
    ]) {
      expect(isSmallTalk(q)).toBe(false);
    }
  });

  it("handles empty input", () => {
    expect(isSmallTalk("")).toBe(false);
  });
});

describe("looksLikeFollowUp", () => {
  it("flags short messages and references to earlier turns", () => {
    for (const q of ["why?", "explain the second point", "what about the dates?", "can you elaborate", "tell me more about that"]) {
      expect(looksLikeFollowUp(q)).toBe(true);
    }
  });

  it("leaves long, self-contained questions alone", () => {
    expect(looksLikeFollowUp("What accuracy did the random forest classifier achieve on the held-out test set?")).toBe(false);
  });
});

import { isComparisonQuestion } from "../src/lib/intent";

describe("isComparisonQuestion", () => {
  it("recognises comparisons across documents", () => {
    for (const q of [
      "Compare the two reports",
      "What is the difference between them?",
      "How do these differ?",
      "Report A vs report B",
      "What do both documents say about revenue?",
      "Summarize each document",
      "What do they have in common?",
      "Across the files, which has the higher total?",
    ]) {
      expect(isComparisonQuestion(q)).toBe(true);
    }
  });

  it("leaves ordinary questions alone", () => {
    for (const q of ["What is the total amount due?", "Summarize this document", "Who signed it?", ""]) {
      expect(isComparisonQuestion(q)).toBe(false);
    }
  });
});
