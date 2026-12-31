"use client";
import { useEffect, useRef, useState } from "react";
import { MarkdownContent } from "./markdown-content";
import { Button } from "./ui/button";
import { parseChatStream, prettifyCitations, type ChatSource, type ChatVerification } from "@/lib/chat-stream";
import { classLabel, fileNoun, starterPrompts, usableClass } from "@/lib/doc-profile";

/** What the chat knows about each selected document (used for the greeting and starter questions). */
export interface ChatDocProfile {
  id: string;
  fileName: string;
  fileType: string;
  pageCount: number | null;
  docClass: string | null;
  confidence: number | null;
}

interface ChatMsg {
  role: "user" | "assistant";
  content: string;
  sources?: ChatSource[];
  verification?: ChatVerification;
  cached?: boolean;
  followUps?: string[];
  stopped?: boolean;
  isError?: boolean;
}

function describe(profile: ChatDocProfile): string {
  const bits: string[] = [];
  if (profile.pageCount) bits.push(`${profile.pageCount} page${profile.pageCount === 1 ? "" : "s"}`);
  const cls = usableClass(profile);
  if (cls) bits.push(classLabel(cls) ?? "");
  return bits.filter(Boolean).length > 0 ? ` (${bits.filter(Boolean).join(" · ")})` : "";
}

// Set to false to hide the suggested next questions shown under answers.
const SHOW_FOLLOW_UP_SUGGESTIONS = true;

function greeting(profiles: ChatDocProfile[]): string {
  if (profiles.length === 1) {
    const p = profiles[0];
    if (fileNoun(profiles) === "image") {
      return `Hi! 👋 I've looked at the image **${p.fileName}** and read the text in it. Just type your question below — for example, ask what it says. (I can read text in images, but I can't describe the picture itself.)`;
    }
    return `Hi! 👋 I've read **${p.fileName}**${describe(p)}. Just type your question below, and I'll answer from the document and point you to the page.`;
  }
  const noun = fileNoun(profiles);
  const plural = noun === "image" ? "images" : noun === "document" ? "documents" : "files";
  const names = profiles.slice(0, 3).map((p) => `**${p.fileName}**`).join(", ");
  const more = profiles.length > 3 ? ` and ${profiles.length - 3} more` : "";
  return `Hi! 👋 I've read ${profiles.length} ${plural}: ${names}${more}. Just type your question below — ask about any of them, or ask me to compare them.`;
}

export function ChatPanel({
  documentIds,
  profiles = [],
}: {
  documentIds: string[];
  profiles?: ChatDocProfile[];
}) {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [openSource, setOpenSource] = useState<string | null>(null);
  const [showIdeas, setShowIdeas] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Keep the newest text in view while an answer streams in.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, loading]);

  // Leaving the page (or switching documents) stops any answer still streaming.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Grow the input with its content, up to a limit.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    // scrollHeight excludes the border, which the box-sizing used here includes;
    // without adding it back the box is 2px too short and shows scroll arrows.
    const border = el.offsetHeight - el.clientHeight;
    const wanted = el.scrollHeight + border;
    el.style.height = `${Math.min(wanted, 140)}px`;
    el.style.overflowY = wanted > 140 ? "auto" : "hidden";
  }, [input]);

  function updateLast(update: (msg: ChatMsg) => ChatMsg) {
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      next[next.length - 1] = update(next[next.length - 1]);
      return next;
    });
  }

  function stop() {
    abortRef.current?.abort();
  }

  function newChat() {
    abortRef.current?.abort();
    setMessages([]);
    setConversationId(undefined);
    setLoading(false);
    setOpenSource(null);
    setShowIdeas(false);
  }

  async function copy(text: string, index: number) {
    try {
      await navigator.clipboard.writeText(prettifyCitations(text));
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex((current) => (current === index ? null : current)), 1500);
    } catch {
      // Clipboard can be blocked (e.g. insecure context); nothing useful to show.
    }
  }

  async function send(raw: string) {
    const question = raw.trim();
    if (!question || loading) return;

    setInput("");
    setLoading(true);
    // Follow-up chips belong to the previous answer only.
    setMessages((prev) => [
      ...prev.map((m) => (m.followUps ? { ...m, followUps: undefined } : m)),
      { role: "user", content: question },
      { role: "assistant", content: "" },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, documentIds, conversationId }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const errorText =
          res.status === 429
            ? data.error ?? "You're sending messages too quickly. Please wait a moment."
            : data.error ?? "Something went wrong.";
        updateLast(() => ({ role: "assistant", content: `⚠️ ${errorText}`, isError: true }));
        return;
      }

      const newConversationId = res.headers.get("X-Conversation-Id");
      if (newConversationId) setConversationId(newConversationId);
      if (!res.body) throw new Error("No response body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const parsed = parseChatStream(buffer);
        updateLast((msg) => ({
          ...msg,
          content: parsed.answer,
          sources: parsed.trailer?.sources ?? msg.sources,
          verification: parsed.trailer?.verification ?? msg.verification,
          cached: parsed.trailer?.cached ?? msg.cached,
          followUps: parsed.followUps ?? msg.followUps,
        }));
        if (parsed.trailer?.conversationId) setConversationId(parsed.trailer.conversationId);
      }

      // One last pass so nothing that arrived in the final chunk is missed.
      buffer += decoder.decode();
      const finalParsed = parseChatStream(buffer);
      updateLast((msg) => ({
        ...msg,
        content: finalParsed.answer || msg.content,
        sources: finalParsed.trailer?.sources ?? msg.sources,
        verification: finalParsed.trailer?.verification ?? msg.verification,
        cached: finalParsed.trailer?.cached ?? msg.cached,
        followUps: finalParsed.followUps ?? msg.followUps,
      }));
    } catch (err) {
      if (controller.signal.aborted) {
        // The user pressed Stop: keep what has been written so far.
        updateLast((msg) => ({ ...msg, content: msg.content || "(stopped)", stopped: true }));
      } else {
        console.error("Chat request failed:", err);
        updateLast(() => ({
          role: "assistant",
          content: "⚠️ Network error — please try again.",
          isError: true,
        }));
      }
    } finally {
      abortRef.current = null;
      setLoading(false);
      inputRef.current?.focus();
    }
  }

  const noun = fileNoun(profiles);
  const starters = starterPrompts(profiles.length === 1 ? profiles[0] : null);
  const chips = profiles.length > 1 ? ["Compare these documents", ...starters.slice(0, 3)] : starters;
  const lastIndex = messages.length - 1;

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto space-y-4 p-4">
        {/* The assistant opens the conversation, like a chatbot would. */}
        {profiles.length > 0 && (
          <div className="text-left">
            <div className="inline-block rounded-2xl px-4 py-2 max-w-[90%] text-sm bg-gray-100 dark:bg-gray-800">
              <MarkdownContent text={greeting(profiles)} />
            </div>
            {messages.length === 0 && (
              <div className="mt-2">
                <button
                  onClick={() => setShowIdeas((v) => !v)}
                  className="text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  aria-expanded={showIdeas}
                >
                  💡 {showIdeas ? "Hide ideas" : "Need ideas?"}
                </button>
                {showIdeas && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {chips.map((p) => (
                      <button
                        key={p}
                        onClick={() => send(p)}
                        className="text-xs rounded-full border border-gray-200 dark:border-gray-700 px-3 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-800"
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {messages.map((m, i) => {
          const isLast = i === lastIndex;
          const waiting = isLast && loading && m.role === "assistant" && !m.content;
          return (
            <div key={i} className={m.role === "user" ? "text-right" : "text-left"}>
              <div
                className={`inline-block rounded-2xl px-4 py-2 max-w-[90%] text-sm text-left ${
                  m.role === "user" ? "bg-brand-500 text-white" : "bg-gray-100 dark:bg-gray-800"
                }`}
              >
                {waiting ? (
                  <div className="flex items-center gap-1 py-1" aria-label="Assistant is thinking">
                    {[0, 150, 300].map((delay) => (
                      <span
                        key={delay}
                        className="h-1.5 w-1.5 rounded-full bg-gray-400 animate-bounce"
                        style={{ animationDelay: `${delay}ms` }}
                      />
                    ))}
                  </div>
                ) : (
                  <MarkdownContent text={prettifyCitations(m.content)} />
                )}
              </div>

              {m.stopped && <p className="mt-1 text-xs text-gray-400">Stopped</p>}

              {m.role === "assistant" && !waiting && m.content && !m.isError && !(isLast && loading) && (
                <div className="mt-1">
                  <button
                    onClick={() => copy(m.content, i)}
                    className="text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  >
                    {copiedIndex === i ? "Copied ✓" : "Copy"}
                  </button>
                </div>
              )}

              {m.cached && !(isLast && loading) && (
                <p className="mt-1 text-xs text-gray-400">⚡ Instant answer — saved from an earlier identical question</p>
              )}

              {m.verification && !(isLast && loading) && (
                <div className="mt-2 max-w-[90%] rounded-lg border border-amber-300/60 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  <p className="font-medium">⚠️ Worth double-checking</p>
                  {m.verification.ungroundedNumbers.length > 0 && (
                    <p>
                      I couldn&apos;t find {m.verification.ungroundedNumbers.length === 1 ? "this figure" : "these figures"} in
                      the passages I read: {m.verification.ungroundedNumbers.join(", ")}.
                    </p>
                  )}
                  {m.verification.invalidCitations.length > 0 && (
                    <p>
                      Citation {m.verification.invalidCitations.map((n) => `[${n}]`).join(", ")} doesn&apos;t match any
                      source.
                    </p>
                  )}
                </div>
              )}

              {m.sources && m.sources.length > 0 && (
                <div className="mt-1 text-xs text-gray-500 space-y-1">
                  <p className="font-medium">Sources</p>
                  {m.sources.map((s, j) => {
                    const key = `${i}-${j}`;
                    const open = openSource === key;
                    return (
                      <div key={key}>
                        <button
                          onClick={() => setOpenSource(open ? null : key)}
                          className="text-left hover:text-brand-500"
                          aria-expanded={open}
                        >
                          {open ? "▾" : "▸"} {s.sourceNumber ? `[${s.sourceNumber}] ` : ""}
                          {s.fileName}
                          {s.pageNumber ? ` — Page ${s.pageNumber}` : ""}
                        </button>
                        {open && (
                          <p className="mt-1 ml-3 border-l-2 border-gray-200 dark:border-gray-700 pl-2 text-gray-500 italic">
                            “{s.excerpt}
                            {s.excerpt.length >= 300 ? "…" : ""}”
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {SHOW_FOLLOW_UP_SUGGESTIONS && isLast && !loading && m.followUps && m.followUps.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-3">
                  {m.followUps.map((q) => (
                    <button
                      key={q}
                      onClick={() => send(q)}
                      className="text-xs rounded-full border border-gray-200 dark:border-gray-700 px-3 py-1.5 text-left hover:bg-gray-50 dark:hover:bg-gray-800"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-gray-200 dark:border-gray-800 p-3 flex gap-2 items-end">
        <textarea
          ref={inputRef}
          rows={1}
          placeholder={`Type your question about ${
            profiles.length > 1 ? `these ${noun === "image" ? "images" : noun === "document" ? "documents" : "files"}` : `this ${noun}`
          }…`}
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends; Shift+Enter adds a new line. Ignore Enter while an
            // input method (e.g. for Indian languages) is composing a word.
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(input);
            }
          }}
          className="flex-1 resize-none rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-500"
        />
        {loading ? (
          <Button variant="secondary" onClick={stop}>
            Stop
          </Button>
        ) : (
          <Button onClick={() => send(input)} disabled={!input.trim()}>
            Send
          </Button>
        )}
        <Button variant="secondary" onClick={newChat}>
          New chat
        </Button>
      </div>
    </div>
  );
}
