// The wire format of POST /api/chat, shared by the server route and the chat
// panel so the two can't drift apart. No server-only imports here: the browser
// bundle uses this file too.
//
// The response body is plain text streamed in pieces:
//
//   <answer text ...> SOURCES_DELIMITER {sources json} FOLLOWUPS_DELIMITER {follow-ups json}
//
// The delimiters contain NUL characters, which a language model never writes
// in normal Markdown, so they can't be confused with answer text.

export const SOURCES_DELIMITER = "\u0000__SOURCES__\u0000";
export const FOLLOWUPS_DELIMITER = "\u0000__FOLLOWUPS__\u0000";

export interface ChatSource {
  sourceNumber?: number; // matches the "[N]" markers in the answer text
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  excerpt: string;
}

/** Problems the answer verifier found (only sent when there are any). */
export interface ChatVerification {
  /** Citation numbers that match no retrieved passage. */
  invalidCitations: number[];
  /** Figures in the answer that appear in none of the retrieved passages. */
  ungroundedNumbers: string[];
}

export interface ChatTrailer {
  conversationId?: string;
  messageId?: string;
  sources: ChatSource[];
  /** True when the answer was replayed from the semantic cache. */
  cached?: boolean;
  /** How the passages were found: hybrid | vector | overview | comparison | agent | smalltalk | cache. */
  mode?: string;
  verification?: ChatVerification;
}

export interface ParsedChatStream {
  /** The answer text received so far, without any part of a delimiter. */
  answer: string;
  /** Present once the sources payload has fully arrived. */
  trailer: ChatTrailer | null;
  /** Present once the follow-up suggestions have fully arrived. */
  followUps: string[] | null;
}

function tryParse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null; // still arriving
  }
}

/** Parses everything received so far. Safe to call after every network chunk. */
export function parseChatStream(buffer: string): ParsedChatStream {
  const s = buffer.indexOf(SOURCES_DELIMITER);
  const f = buffer.indexOf(FOLLOWUPS_DELIMITER);
  const markers = [s, f].filter((i) => i !== -1);

  let answer = markers.length > 0 ? buffer.slice(0, Math.min(...markers)) : buffer;
  if (markers.length === 0) {
    // A delimiter may be only half-received at the end of this chunk; never
    // show it. (NUL never appears in real answer text.)
    const nul = answer.indexOf("\u0000");
    if (nul !== -1) answer = answer.slice(0, nul);
  }

  let trailer: ChatTrailer | null = null;
  if (s !== -1) {
    const jsonEnd = f !== -1 && f > s ? f : undefined;
    trailer = tryParse<ChatTrailer>(buffer.slice(s + SOURCES_DELIMITER.length, jsonEnd));
  }

  let followUps: string[] | null = null;
  if (f !== -1) {
    const parsed = tryParse<{ followUps?: unknown }>(buffer.slice(f + FOLLOWUPS_DELIMITER.length));
    if (parsed && Array.isArray(parsed.followUps)) {
      followUps = parsed.followUps.filter((q): q is string => typeof q === "string");
    }
  }

  return { answer, trailer, followUps };
}

/**
 * The model cites passages as "[Source 2]" or "[Source 1: file.pdf, page 3]".
 * For display those become a compact "[2]" / "[2, 3]", matching the numbers
 * shown next to each listed source.
 */
export function prettifyCitations(text: string): string {
  // Also accepts full-width brackets and a missing space ("【Source1】"), which
  // some models produce.
  return text.replace(
    /[\[【〔［]\s*Sources?\s*(\d+(?:\s*,\s*\d+)*)[^\]】〕］]*[\]】〕］]/gi,
    (_match, nums: string) => `[${nums.replace(/\s*,\s*/g, ", ")}]`
  );
}
