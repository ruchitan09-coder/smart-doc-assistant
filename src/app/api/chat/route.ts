import { createClient } from "@/lib/supabase/server";
import { prisma } from "@/lib/prisma";
import { embedQuery } from "@/lib/embeddings";
import {
  findRelevantChunks,
  findOverviewChunks,
  hybridSearchChunks,
  hybridSearchPerDocument,
  type RetrievedChunk,
} from "@/lib/vector";
import { isRelevantChunk } from "@/lib/retrieval";
import { rerankChunks } from "@/lib/rerank";
import { verifyAnswer, hasIssues, type Verification } from "@/lib/verify-answer";
import { makeDocKey, lookupCache, storeCache, type CachedAnswer } from "@/lib/semantic-cache";
import { logUsage, estimateTokens } from "@/lib/usage";
import { runAgent, type AgentResult } from "@/lib/agent";
import { isBroadQuestion, isSmallTalk, isComparisonQuestion, looksLikeFollowUp } from "@/lib/intent";
import { profileLine, starterPrompts, fileNoun, type DocumentProfile } from "@/lib/doc-profile";
import {
  generateAnswerStream,
  condenseQuestion,
  suggestFollowUps,
  agentLLM,
  buildAgentSystemPrompt,
  CHAT_MODEL,
  type ChatHistoryMessage,
} from "@/lib/groq";
import { pickCitedSources } from "@/lib/citations";
import { SOURCES_DELIMITER, FOLLOWUPS_DELIMITER } from "@/lib/chat-stream";
import { getOrCreateUser } from "@/lib/get-or-create-user";
import { enforceRateLimit, RateLimitExceededError } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 60;

// The streamed response format (answer text, then a sources payload, then
// suggested follow-ups) is defined in src/lib/chat-stream.ts, shared with the
// chat panel.

const MAX_QUESTION_LENGTH = 4000;
const MAX_DOCUMENTS = 20;
// How many previous messages (user + assistant) are sent to the model so it
// can understand follow-up questions.
const HISTORY_LIMIT = 8;

// Chunks farther than this (cosine distance, 0 = identical) are treated as
// "not relevant". Measured with this app's all-MiniLM-L6-v2 embeddings:
// specific questions that the document answers land around 0.3-0.6, while
// unrelated questions land around 0.85-1.0, so 0.8 sits in the gap. It is
// only a first filter -- the model is also told to say "not found" when the
// context doesn't contain the answer. Broad questions ("summarize this")
// skip the cutoff entirely (see isBroadQuestion). Override without a code
// change via the RETRIEVAL_MAX_DISTANCE env var.
const DEFAULT_MAX_DISTANCE = 0.8;
function getMaxDistance(): number {
  const fromEnv = Number(process.env.RETRIEVAL_MAX_DISTANCE);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_MAX_DISTANCE;
}

// Streams a stored answer in small pieces, so a cached or agent answer reaches
// the browser through exactly the same path as a live one.
async function* replay(text: string): AsyncGenerator<string> {
  for (let i = 0; i < text.length; i += 48) yield text.slice(i, i + 48);
}

interface SourceOut {
  sourceNumber: number;
  chunkId: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  excerpt: string;
}

function jsonError(message: string, status: number, extraHeaders?: Record<string, string>) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

// POST /api/chat
// body: { question: string, documentIds: string[], conversationId?: string }
// Streams the answer as plain text chunks (so the UI can render it
// incrementally), followed by SOURCES_DELIMITER + a JSON payload of
// { conversationId, sources, messageId } once generation finishes. The
// conversationId is also returned early via the X-Conversation-Id response
// header, in case the client wants it before the stream completes.
export async function POST(request: Request) {
  const startedAt = Date.now();
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return jsonError("Unauthorized", 401);
  await getOrCreateUser(user);

  // 20 questions per minute per user -- generous for real use, cheap
  // insurance against a script looping requests against the (paid-at-scale)
  // Groq API.
  try {
    await enforceRateLimit(`chat:${user.id}`, 20, 60);
  } catch (err) {
    if (err instanceof RateLimitExceededError) {
      return jsonError(
        "You're sending messages too quickly. Please wait a moment and try again.",
        429,
        { "Retry-After": String(err.result.retryAfterSeconds) }
      );
    }
    throw err;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Request body must be valid JSON", 400);
  }
  if (!body || typeof body !== "object") {
    return jsonError("Invalid request body", 400);
  }
  const { question: rawQuestion, documentIds: rawDocumentIds, conversationId: rawConversationId } =
    body as Record<string, unknown>;

  const question = typeof rawQuestion === "string" ? rawQuestion.trim() : "";
  if (!question) {
    return jsonError("question is required", 400);
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    return jsonError(`question must be ${MAX_QUESTION_LENGTH} characters or fewer`, 400);
  }
  if (
    !Array.isArray(rawDocumentIds) ||
    rawDocumentIds.length === 0 ||
    rawDocumentIds.length > MAX_DOCUMENTS ||
    rawDocumentIds.some((id) => typeof id !== "string" || id.length === 0)
  ) {
    return jsonError(`documentIds must contain between 1 and ${MAX_DOCUMENTS} document IDs`, 400);
  }
  const documentIds = [...new Set(rawDocumentIds as string[])];
  const conversationId = typeof rawConversationId === "string" ? rawConversationId : undefined;

  // Enforce ownership: only search within documents this user actually owns.
  const ownedDocs = await prisma.document.findMany({
    where: { id: { in: documentIds }, ownerId: user.id },
    select: { id: true },
  });
  const ownedIds = ownedDocs.map((d) => d.id);
  if (ownedIds.length === 0) {
    return jsonError("No accessible documents found", 403);
  }

  let conversation = conversationId
    ? await prisma.conversation.findFirst({ where: { id: conversationId, ownerId: user.id } })
    : null;

  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        ownerId: user.id,
        title: question.slice(0, 60),
        conversationDocs: { create: ownedIds.map((documentId) => ({ documentId })) },
      },
    });
  } else {
    // The user may have added more documents to an existing conversation.
    await prisma.conversationDocument.createMany({
      data: ownedIds.map((documentId) => ({ conversationId: conversation!.id, documentId })),
      skipDuplicates: true,
    });
  }

  // Load recent turns BEFORE saving the new question, so the history is
  // strictly "what was said earlier". Failed generations are internal
  // placeholders, not real answers, so they're left out.
  const previousMessages = await prisma.message.findMany({
    where: { conversationId: conversation.id },
    orderBy: { createdAt: "desc" },
    take: HISTORY_LIMIT,
    select: { role: true, content: true },
  });
  const history: ChatHistoryMessage[] = previousMessages
    .reverse()
    .filter((m) => !m.content.startsWith("[Generation failed:"))
    .map((m) => ({
      role: m.role === "USER" ? ("user" as const) : ("assistant" as const),
      content: m.content,
    }));

  await prisma.message.create({
    data: { conversationId: conversation.id, role: "USER", content: question },
  });

  // What the assistant knows about each selected document before reading any
  // passage: name, format, length and the type predicted by the classifier.
  const docRows = await prisma.document.findMany({
    where: { id: { in: ownedIds } },
    select: {
      id: true,
      fileName: true,
      fileType: true,
      pageCount: true,
      updatedAt: true,
      modelPredictions: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { predictedClass: true, confidence: true },
      },
    },
  });
  const docOrder = new Map(ownedIds.map((id, i) => [id, i]));
  const sortedDocs = [...docRows].sort((a, b) => (docOrder.get(a.id) ?? 0) - (docOrder.get(b.id) ?? 0));
  const profiles: DocumentProfile[] = sortedDocs.map((d) => ({
    fileName: d.fileName,
    fileType: d.fileType,
    pageCount: d.pageCount,
    docClass: d.modelPredictions[0]?.predictedClass ?? null,
    confidence: d.modelPredictions[0]?.confidence ?? null,
  }));
  const profileText = profiles.map(profileLine).join("\n");

  // --- Work out what kind of message this is and gather what the answer needs.
  //   small talk -> no document search at all ("hi", "thanks", "what can you do?")
  //   cached     -> the same first question about the same documents was answered before
  //   agent      -> (ENABLE_AGENT=true) comparison across several documents, with tool calls
  //   broad      -> an even sample of the whole document ("summarize this")
  //   specific   -> hybrid search (semantic + keyword), optionally reranked
  //
  // Every upgraded step (cache, hybrid search, reranker, agent, usage log) is
  // wrapped so that if it fails the chat falls back to the plain behaviour
  // instead of failing the question.
  const smallTalk = isSmallTalk(question);
  const maxDistance = getMaxDistance();
  const docKey = makeDocKey(sortedDocs);
  // Only the FIRST question of a conversation is cached: a follow-up's meaning depends on earlier messages.
  const cacheEligible = !smallTalk && history.length === 0;

  let retrieved: RetrievedChunk[] = [];
  let looseMatch = false;
  let retrievalMode = "hybrid";
  let queryEmbedding: number[] | null = null;
  let cached: CachedAnswer | null = null;
  let agentResult: AgentResult | null = null;

  if (!smallTalk) {
    // A follow-up like "explain the second point" means nothing on its own, so
    // it is rewritten into a standalone question first. If that fails, fall back
    // to appending the previous question.
    let searchQuestion = question;
    if (history.length > 0 && looksLikeFollowUp(question)) {
      searchQuestion = await condenseQuestion(history, question);
      if (searchQuestion === question) {
        const lastUser = [...history].reverse().find((m) => m.role === "user");
        if (lastUser && question.split(/\s+/).length <= 8) {
          searchQuestion = `${question}\n${lastUser.content.slice(0, 300)}`;
        }
      }
    }

    const embedding = await embedQuery(searchQuestion);
    queryEmbedding = embedding;

    if (cacheEligible) {
      try {
        cached = await lookupCache(user.id, docKey, embedding);
      } catch (err) {
        console.error("Semantic cache lookup failed (is the latest migration applied?):", err instanceof Error ? err.message : err);
      }
    }

    const comparison = sortedDocs.length >= 2 && isComparisonQuestion(question);

    if (!cached && comparison && process.env.ENABLE_AGENT === "true") {
      try {
        const result = await runAgent({
          llm: agentLLM,
          system: buildAgentSystemPrompt(profileText),
          history,
          question,
          documents: sortedDocs.map((d) => ({
            id: d.id,
            fileName: d.fileName,
            fileType: d.fileType,
            pageCount: d.pageCount,
          })),
          search: async (query, ids) => {
            const queryVector = await embedQuery(query);
            const found = await hybridSearchChunks(query, queryVector, ids, { limit: 6 });
            return found.filter((c) => isRelevantChunk(query, c, maxDistance)).slice(0, 4);
          },
        });
        if (result.answer && result.sources.length > 0) agentResult = result;
      } catch (err) {
        console.error("Agent failed; using the standard pipeline:", err instanceof Error ? err.message : err);
      }
    }

    if (cached) {
      retrievalMode = "cache";
    } else if (agentResult) {
      retrieved = agentResult.sources;
      retrievalMode = "agent";
    } else if (isBroadQuestion(question)) {
      // Similarity search can't match "summarize this document", so use an even
      // sample of each document plus the nearest chunks (no cutoff), in reading order.
      const [overview, nearest] = await Promise.all([
        findOverviewChunks(ownedIds, 12),
        findRelevantChunks(embedding, ownedIds, 4),
      ]);
      const byId = new Map<string, RetrievedChunk>();
      for (const chunk of [...overview, ...nearest]) byId.set(chunk.id, chunk);
      retrieved = [...byId.values()].sort(
        (a, b) =>
          (docOrder.get(a.documentId) ?? 0) - (docOrder.get(b.documentId) ?? 0) ||
          a.chunkIndex - b.chunkIndex
      );
      retrievalMode = "overview";
    } else {
      let candidates: RetrievedChunk[];
      try {
        if (process.env.HYBRID_SEARCH === "false") {
          candidates = await findRelevantChunks(embedding, ownedIds, 12);
          retrievalMode = "vector";
        } else if (comparison) {
          // Evidence from EACH document, not just the best-matching one.
          candidates = await hybridSearchPerDocument(searchQuestion, embedding, ownedIds, 3);
          retrievalMode = "comparison";
        } else {
          candidates = await hybridSearchChunks(searchQuestion, embedding, ownedIds, { limit: 12 });
        }
      } catch (err) {
        console.error("Hybrid search failed; using vector search:", err instanceof Error ? err.message : err);
        candidates = await findRelevantChunks(embedding, ownedIds, 12);
        retrievalMode = "vector";
      }

      const relevant = candidates.filter((c) => isRelevantChunk(searchQuestion, c, maxDistance));
      retrieved =
        retrievalMode === "comparison"
          ? relevant
              .sort((a, b) => (docOrder.get(a.documentId) ?? 0) - (docOrder.get(b.documentId) ?? 0))
              .slice(0, 12)
          : await rerankChunks(searchQuestion, relevant, 6);

      if (retrieved.length === 0) {
        // Nothing is close to the question. Instead of a canned "not found", give
        // the model a general sample so it can say what the document does cover
        // and suggest better questions. It is told the match is loose.
        retrieved = await findOverviewChunks(ownedIds, 8);
        looseMatch = true;
        retrievalMode = "overview";
      }
    }
  }

  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, text: string) => {
    try {
      controller.enqueue(encoder.encode(text));
    } catch {
      // The client already disconnected (e.g. pressed Stop) -- nothing to send to.
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let fullAnswer = "";
      let firstTokenMs: number | null = null;
      const usageBox: { value: { promptTokens: number; completionTokens: number } | null } = { value: null };
      try {
        if (!smallTalk && !cached && retrieved.length === 0) {
          // Only possible when the selected documents contain no searchable chunks.
          const noun = fileNoun(profiles);
          const noTextAnswer = `I can't read any text from the selected ${noun}(s) yet. If one is still processing, give it a moment; if it failed, open it and use Retry processing.`;
          send(controller, noTextAnswer);
          const assistantMessage = await prisma.message.create({
            data: { conversationId: conversation!.id, role: "ASSISTANT", content: noTextAnswer },
          });
          send(
            controller,
            `${SOURCES_DELIMITER}${JSON.stringify({
              conversationId: conversation!.id,
              sources: [],
              messageId: assistantMessage.id,
            })}`
          );
          controller.close();
          return;
        }

        const context = retrieved
          .map(
            (r, i) =>
              `[Source ${i + 1}: ${r.fileName}${r.pageNumber ? `, page ${r.pageNumber}` : ""}]\n${r.content}`
          )
          .join("\n\n---\n\n");

        const deltas: AsyncIterable<string> = cached
          ? replay(cached.answer)
          : agentResult
            ? replay(agentResult.answer)
            : generateAnswerStream(
                {
                  question,
                  context,
                  history,
                  profiles: profileText,
                  mode: smallTalk ? "smalltalk" : "document",
                  looseMatch,
                },
                request.signal,
                { onUsage: (u) => (usageBox.value = u) }
              );

        for await (const delta of deltas) {
          if (firstTokenMs === null) firstTokenMs = Date.now() - startedAt;
          fullAnswer += delta;
          send(controller, delta);
        }
        const answerDoneMs = Date.now() - startedAt;

        if (!fullAnswer) fullAnswer = "No response generated.";

        const assistantMessage = await prisma.message.create({
          data: { conversationId: conversation!.id, role: "ASSISTANT", content: fullAnswer },
        });

        // Which passages to show/save: the ones the answer actually cited (small talk
        // cites nothing; for a loose match, an answer that cites nothing shows no
        // sources). sourceNumber is the "[Source N]" label the model saw, so the UI
        // can show the same number next to each listed source.
        const numbered: SourceOut[] = retrieved.map((r, i) => ({
          sourceNumber: i + 1,
          chunkId: r.id,
          documentId: r.documentId,
          fileName: r.fileName,
          pageNumber: r.pageNumber,
          excerpt: r.content.slice(0, 300),
        }));
        const usedSources: SourceOut[] = cached
          ? cached.sources.map((s, i) => ({ ...s, sourceNumber: s.sourceNumber ?? i + 1 }))
          : smallTalk
            ? []
            : pickCitedSources(fullAnswer, numbered, { fallbackToAll: !looseMatch });

        if (usedSources.length > 0) {
          try {
            await prisma.sourceReference.createMany({
              data: usedSources.map((r) => ({
                messageId: assistantMessage.id,
                documentId: r.documentId,
                chunkId: r.chunkId,
                pageNumber: r.pageNumber,
                excerpt: r.excerpt,
              })),
            });
          } catch (err) {
            console.error("Could not save source references:", err instanceof Error ? err.message : err);
          }
        }

        // Post-generation checks: citations must point at real passages, and
        // figures in the answer must appear in them. Shown as a warning, since
        // the answer has already streamed.
        let verification: Verification | null = null;
        if (!smallTalk && !cached && !looseMatch && retrieved.length > 0) {
          try {
            verification = verifyAnswer({ answer: fullAnswer, question, contexts: retrieved.map((r) => r.content) });
          } catch (err) {
            console.error("Answer verification failed:", err instanceof Error ? err.message : err);
          }
        }
        const flagged = verification !== null && hasIssues(verification);

        send(
          controller,
          `${SOURCES_DELIMITER}${JSON.stringify({
            conversationId: conversation!.id,
            sources: usedSources.map((r) => ({
              sourceNumber: r.sourceNumber,
              documentId: r.documentId,
              fileName: r.fileName,
              pageNumber: r.pageNumber,
              excerpt: r.excerpt,
            })),
            messageId: assistantMessage.id,
            cached: Boolean(cached),
            mode: smallTalk ? "smalltalk" : retrievalMode,
            verification: flagged
              ? {
                  invalidCitations: verification!.invalidCitations,
                  ungroundedNumbers: verification!.ungroundedNumbers,
                }
              : undefined,
          })}`
        );

        // Suggested next questions, last, so nothing above waits for them.
        // Small talk uses the cheap starter list instead of another model call.
        const followUps = cached
          ? cached.followUps
          : smallTalk
            ? starterPrompts(profiles[0] ?? null).slice(0, 3)
            : await suggestFollowUps(question, fullAnswer, profileText);
        send(controller, `${FOLLOWUPS_DELIMITER}${JSON.stringify({ followUps })}`);

        // Bookkeeping that must never affect the answer: remember it for next
        // time, and record usage for the dashboard.
        const tokensReported = usageBox.value !== null;
        const promptTokens = cached
          ? 0
          : usageBox.value?.promptTokens ??
            estimateTokens(`${context}${question}${profileText}${history.map((h) => h.content).join(" ")}`) + 700;
        const completionTokens = cached ? 0 : usageBox.value?.completionTokens ?? estimateTokens(fullAnswer);

        const bookkeeping: Array<Promise<unknown>> = [
          logUsage({
            userId: user.id,
            conversationId: conversation!.id,
            model: cached ? "cache" : CHAT_MODEL,
            mode: cached ? "cache" : smallTalk ? "smalltalk" : retrievalMode,
            cached: Boolean(cached),
            promptTokens,
            completionTokens,
            tokensEstimated: !cached && !tokensReported,
            ttftMs: cached ? null : firstTokenMs,
            latencyMs: answerDoneMs,
            retrievedChunks: retrieved.length,
            groundingWarnings: verification
              ? verification.invalidCitations.length + verification.ungroundedNumbers.length
              : 0,
          }),
        ];
        if (cacheEligible && !cached && queryEmbedding && !flagged && fullAnswer !== "No response generated.") {
          bookkeeping.push(
            storeCache({
              ownerId: user.id,
              docKey,
              question,
              questionEmbedding: queryEmbedding,
              answer: fullAnswer,
              sources: usedSources,
              followUps,
            })
          );
        }
        const outcomes = await Promise.allSettled(bookkeeping);
        for (const outcome of outcomes) {
          if (outcome.status === "rejected") {
            console.error("Usage/cache bookkeeping failed (is the latest migration applied?):",
              outcome.reason instanceof Error ? outcome.reason.message : outcome.reason);
          }
        }

        controller.close();
      } catch (err) {
        if (request.signal.aborted) {
          // The user pressed Stop (or left the page): keep the partial answer so
          // the conversation history matches what they saw, then end quietly.
          if (fullAnswer.trim()) {
            await prisma.message
              .create({ data: { conversationId: conversation!.id, role: "ASSISTANT", content: fullAnswer } })
              .catch(() => {});
          }
          try {
            controller.close();
          } catch {
            // already closed
          }
          return;
        }

        // Persist what we can even on a mid-stream failure, so the
        // conversation history isn't left silently inconsistent.
        send(controller, "\n\n⚠️ Something went wrong while generating this answer.");
        await prisma.message
          .create({
            data: {
              conversationId: conversation!.id,
              role: "ASSISTANT",
              content: `[Generation failed: ${err instanceof Error ? err.message : "unknown error"}]`,
            },
          })
          .catch(() => {});
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Conversation-Id": conversation.id,
      "Cache-Control": "no-cache, no-transform",
    },
  });
}
