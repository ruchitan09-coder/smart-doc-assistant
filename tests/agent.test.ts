import { describe, it, expect } from "vitest";
import { runAgent, type AgentLLM, type AgentLLMResult, type AgentChatMessage } from "../src/lib/agent";

const docs = [
  { id: "d1", fileName: "Report-2025.pdf", fileType: "pdf", pageCount: 10 },
  { id: "d2", fileName: "Report-2026.pdf", fileType: "pdf", pageCount: 12 },
];

const chunk = (id: string, documentId: string, fileName: string, content: string, pageNumber: number | null = 1) => ({
  id, documentId, fileName, content, pageNumber, chunkIndex: 0, distance: 0.3,
});

/** A model that plays back a fixed script and records what it was asked. */
function scripted(steps: AgentLLMResult[]) {
  const seen: Array<{ messages: AgentChatMessage[]; allowTools: boolean }> = [];
  let i = 0;
  const llm: AgentLLM = async (messages, { allowTools }) => {
    seen.push({ messages: messages.map((m) => ({ ...m })), allowTools });
    return steps[Math.min(i++, steps.length - 1)];
  };
  return { llm, seen };
}

const call = (id: string, name: string, args: unknown) => ({ id, name, arguments: typeof args === "string" ? args : JSON.stringify(args) });

describe("runAgent", () => {
  it("searches each document, numbers the passages across calls, and returns the final answer", async () => {
    const { llm, seen } = scripted([
      { content: null, toolCalls: [call("c1", "search_documents", { query: "revenue", document: "Report-2025.pdf" }), call("c2", "search_documents", { query: "revenue", document: "Report-2026.pdf" })] },
      { content: "Revenue rose from 10 to 12 [Source 1][Source 2].", toolCalls: [] },
    ]);
    const searched: Array<{ query: string; ids: string[] }> = [];
    const result = await runAgent({
      llm, system: "sys", history: [], question: "Compare revenue", documents: docs,
      search: async (query, ids) => {
        searched.push({ query, ids });
        return ids[0] === "d1" ? [chunk("k1", "d1", "Report-2025.pdf", "Revenue was 10M.")] : [chunk("k2", "d2", "Report-2026.pdf", "Revenue was 12M.", 4)];
      },
    });

    expect(searched).toEqual([{ query: "revenue", ids: ["d1"] }, { query: "revenue", ids: ["d2"] }]);
    expect(result.answer).toBe("Revenue rose from 10 to 12 [Source 1][Source 2].");
    expect(result.sources.map((s) => s.id)).toEqual(["k1", "k2"]);
    expect(result.steps).toBe(2);
    expect(result.toolCalls.length).toBe(2);

    const secondCall = seen[1].messages;
    const toolMessages = secondCall.filter((m) => m.role === "tool");
    expect(toolMessages.length).toBe(2);
    expect((toolMessages[0].content ?? "").startsWith("[Source 1: Report-2025.pdf, page 1]")).toBe(true);
    expect((toolMessages[1].content ?? "").startsWith("[Source 2: Report-2026.pdf, page 4]")).toBe(true);
    expect(seen[0].allowTools).toBe(true);
  });

  it("includes earlier conversation turns and the question", async () => {
    const { llm, seen } = scripted([{ content: "ok", toolCalls: [] }]);
    await runAgent({
      llm, system: "sys", question: "and 2026?", documents: docs, search: async () => [],
      history: [{ role: "user", content: "revenue in 2025?" }, { role: "assistant", content: "10M" }],
    });
    expect(seen[0].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(seen[0].messages[3].content).toBe("and 2026?");
  });

  it("reuses the same source number when a passage is found twice", async () => {
    const { llm } = scripted([
      { content: null, toolCalls: [call("a", "search_documents", { query: "x" })] },
      { content: null, toolCalls: [call("b", "search_documents", { query: "y" })] },
      { content: "done", toolCalls: [] },
    ]);
    const result = await runAgent({
      llm, system: "s", history: [], question: "q", documents: docs,
      search: async () => [chunk("same", "d1", "Report-2025.pdf", "text")],
    });
    expect(result.sources.length).toBe(1);
  });

  it("tells the model when tool arguments are not valid JSON, and carries on", async () => {
    const { llm, seen } = scripted([
      { content: null, toolCalls: [call("a", "search_documents", "{not json")] },
      { content: "recovered", toolCalls: [] },
    ]);
    const result = await runAgent({ llm, system: "s", history: [], question: "q", documents: docs, search: async () => [] });
    const tool = seen[1].messages.find((m) => m.role === "tool");
    expect((tool?.content ?? "").startsWith("Error: the tool arguments were not valid JSON")).toBe(true);
    expect(result.answer).toBe("recovered");
  });

  it("lists the available files when the model names one that does not exist", async () => {
    const { llm, seen } = scripted([
      { content: null, toolCalls: [call("a", "search_documents", { query: "x", document: "nope.pdf" })] },
      { content: "ok", toolCalls: [] },
    ]);
    await runAgent({ llm, system: "s", history: [], question: "q", documents: docs, search: async () => [] });
    const tool = seen[1].messages.find((m) => m.role === "tool");
    expect((tool?.content ?? "").includes("Report-2025.pdf, Report-2026.pdf")).toBe(true);
  });

  it("matches a document by part of its name", async () => {
    const { llm } = scripted([
      { content: null, toolCalls: [call("a", "search_documents", { query: "x", document: "2026" })] },
      { content: "ok", toolCalls: [] },
    ]);
    const ids: string[][] = [];
    await runAgent({ llm, system: "s", history: [], question: "q", documents: docs, search: async (_q, i) => { ids.push(i); return []; } });
    expect(ids).toEqual([["d2"]]);
  });

  it("turns a failing search into an error message instead of crashing", async () => {
    const { llm, seen } = scripted([
      { content: null, toolCalls: [call("a", "search_documents", { query: "x" })] },
      { content: "could not search", toolCalls: [] },
    ]);
    const result = await runAgent({
      llm, system: "s", history: [], question: "q", documents: docs,
      search: async () => { throw new Error("db down"); },
    });
    expect((seen[1].messages.find((m) => m.role === "tool")?.content ?? "").includes("db down")).toBe(true);
    expect(result.answer).toBe("could not search");
  });

  it("answers list_documents without searching", async () => {
    const { llm, seen } = scripted([
      { content: null, toolCalls: [call("a", "list_documents", {})] },
      { content: "two files", toolCalls: [] },
    ]);
    let searches = 0;
    await runAgent({ llm, system: "s", history: [], question: "q", documents: docs, search: async () => { searches++; return []; } });
    expect(searches).toBe(0);
    expect((seen[1].messages.find((m) => m.role === "tool")?.content ?? "").includes("Report-2025.pdf (PDF, 10 pages)")).toBe(true);
  });

  it("withdraws the tools on the last allowed step and gives up cleanly if the model still wants them", async () => {
    const { llm, seen } = scripted([{ content: null, toolCalls: [call("a", "search_documents", { query: "x" })] }]);
    const result = await runAgent({ llm, system: "s", history: [], question: "q", documents: docs, search: async () => [], maxSteps: 3 });
    expect(seen.map((s) => s.allowTools)).toEqual([true, true, false]);
    expect(result.answer).toBe("");
  });

  it("stops adding sources once the limit is reached", async () => {
    const { llm } = scripted([
      { content: null, toolCalls: [call("a", "search_documents", { query: "x" })] },
      { content: "done", toolCalls: [] },
    ]);
    const many = Array.from({ length: 20 }, (_, i) => chunk(`k${i}`, "d1", "Report-2025.pdf", `text ${i}`));
    const result = await runAgent({ llm, system: "s", history: [], question: "q", documents: docs, search: async () => many, maxSources: 5 });
    expect(result.sources.length).toBe(5);
  });
});
