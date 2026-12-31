// A small tool-calling agent for questions that need several lookups, such as
// comparing documents: instead of one retrieval step, the model decides what to
// search for, looks at the results, and may search again before it answers.
//
// The language model is INJECTED (the `llm` function), so this loop can be unit
// tested with a scripted fake and swapped for another provider. The Groq
// implementation lives in src/lib/groq.ts.
//
// Passages returned by searches are numbered globally ("[Source 1]", "[Source
// 2]", ... across all calls), which is what lets the final answer carry
// verifiable citations and lets the verifier check them.

import type { RetrievedChunk } from "./vector";

export interface AgentToolCallRequest {
  id: string;
  name: string;
  arguments: string; // JSON text, as produced by the model
}

export interface AgentChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export interface AgentLLMResult {
  content: string | null;
  toolCalls: AgentToolCallRequest[];
}

export type AgentLLM = (
  messages: AgentChatMessage[],
  options: { allowTools: boolean }
) => Promise<AgentLLMResult>;

export interface AgentDocument {
  id: string;
  fileName: string;
  fileType: string;
  pageCount: number | null;
}

/** Tool definitions in the OpenAI-compatible format that Groq accepts. */
export const AGENT_TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "list_documents",
      description: "List the files available in this chat, with their type and page count.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "search_documents",
      description:
        "Search the files for passages relevant to a query. Returns numbered passages such as [Source 3: report.pdf, page 2]. To compare files, call this once per file.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to look for. Be specific; include names, numbers or terms you expect." },
          document: {
            type: "string",
            description: "File name of ONE file to search. Omit to search all files together.",
          },
        },
        required: ["query"],
      },
    },
  },
] as const;

export interface AgentResult {
  answer: string;
  /** Every passage the agent retrieved, in "[Source N]" order (N = index + 1). */
  sources: RetrievedChunk[];
  steps: number;
  toolCalls: Array<{ name: string; arguments: unknown }>;
}

export interface RunAgentOptions {
  llm: AgentLLM;
  system: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  question: string;
  documents: AgentDocument[];
  search: (query: string, documentIds: string[]) => Promise<RetrievedChunk[]>;
  /** Model calls allowed in total; the last one is made without tools to force an answer. */
  maxSteps?: number;
  maxSources?: number;
}

const MAX_PASSAGE_CHARS = 1500;

function resolveDocuments(reference: unknown, documents: AgentDocument[]): AgentDocument[] | null {
  if (typeof reference !== "string" || !reference.trim() || /^all$/i.test(reference.trim())) return documents;
  const wanted = reference.trim().toLowerCase();
  const exact = documents.filter((d) => d.fileName.toLowerCase() === wanted);
  if (exact.length > 0) return exact;
  const partial = documents.filter((d) => d.fileName.toLowerCase().includes(wanted));
  return partial.length > 0 ? partial : null;
}

export async function runAgent(options: RunAgentOptions): Promise<AgentResult> {
  const { llm, system, history, question, documents, search } = options;
  const maxSteps = Math.max(2, options.maxSteps ?? 4);
  const maxSources = options.maxSources ?? 12;

  const sources: RetrievedChunk[] = [];
  const numberOf = new Map<string, number>(); // chunk id -> source number
  const performed: AgentResult["toolCalls"] = [];

  const messages: AgentChatMessage[] = [
    { role: "system", content: system },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: question },
  ];

  async function execute(call: AgentToolCallRequest): Promise<string> {
    let args: Record<string, unknown>;
    try {
      const parsed: unknown = call.arguments ? JSON.parse(call.arguments) : {};
      args = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return "Error: the tool arguments were not valid JSON. Call the tool again with valid JSON.";
    }
    performed.push({ name: call.name, arguments: args });

    if (call.name === "list_documents") {
      return documents
        .map((d) => `- ${d.fileName} (${d.fileType.toUpperCase()}${d.pageCount ? `, ${d.pageCount} pages` : ""})`)
        .join("\n");
    }

    if (call.name === "search_documents") {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return "Error: search_documents needs a non-empty `query`.";

      const targets = resolveDocuments(args.document, documents);
      if (!targets) {
        return `Error: no file matches "${String(args.document)}". Available files: ${documents.map((d) => d.fileName).join(", ")}.`;
      }

      let found: RetrievedChunk[];
      try {
        found = await search(query, targets.map((d) => d.id));
      } catch (err) {
        return `Error: the search failed (${err instanceof Error ? err.message : "unknown error"}).`;
      }

      const lines: string[] = [];
      for (const chunk of found) {
        let n = numberOf.get(chunk.id);
        if (n === undefined) {
          if (sources.length >= maxSources) continue;
          sources.push(chunk);
          n = sources.length;
          numberOf.set(chunk.id, n);
        }
        lines.push(
          `[Source ${n}: ${chunk.fileName}${chunk.pageNumber ? `, page ${chunk.pageNumber}` : ""}]\n${chunk.content.slice(0, MAX_PASSAGE_CHARS)}`
        );
      }
      return lines.length > 0 ? lines.join("\n\n---\n\n") : "No relevant passages found for that query.";
    }

    return `Error: unknown tool "${call.name}". Use list_documents or search_documents.`;
  }

  for (let step = 1; step <= maxSteps; step++) {
    const isLastStep = step === maxSteps;
    const result = await llm(messages, { allowTools: !isLastStep });

    if (result.toolCalls.length === 0) {
      return { answer: (result.content ?? "").trim(), sources, steps: step, toolCalls: performed };
    }

    messages.push({
      role: "assistant",
      content: result.content,
      tool_calls: result.toolCalls.map((c) => ({
        id: c.id,
        type: "function" as const,
        function: { name: c.name, arguments: c.arguments },
      })),
    });
    for (const call of result.toolCalls) {
      messages.push({ role: "tool", tool_call_id: call.id, content: await execute(call) });
    }
  }

  // The model kept asking for tools even when none were offered: give up cleanly.
  return { answer: "", sources, steps: maxSteps, toolCalls: performed };
}
