// Usage and cost observability for the chatbot: one UsageLog row per question,
// summarised on the dashboard. All access is raw SQL so this file works with
// the Prisma client you already have generated.
//
// Everything here is best-effort: logging must never break or slow a chat
// answer, so callers wrap these functions in try/catch (and the table may not
// exist yet if the latest migration has not been applied).

import { randomUUID } from "node:crypto";
import { prisma } from "./prisma";

export interface UsageEntry {
  userId: string;
  conversationId: string | null;
  model: string;
  /** How the answer was produced: "hybrid" | "overview" | "comparison" | "agent" | "smalltalk" | "cache". */
  mode: string;
  cached: boolean;
  promptTokens: number;
  completionTokens: number;
  /** True when the token counts are estimates (the provider did not report usage). */
  tokensEstimated: boolean;
  /** Time to first token, in ms (null for cached answers). */
  ttftMs: number | null;
  latencyMs: number;
  retrievedChunks: number;
  /** Number of verifier warnings (unsupported figures + bad citations). */
  groundingWarnings: number;
}

/** Rough token estimate (about four characters per token) used when the API reports none. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function positiveNumber(value: string | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Cost in USD from per-million-token prices set in the environment
 * (LLM_PRICE_INPUT_PER_M, LLM_PRICE_OUTPUT_PER_M). Unset means 0 -- the
 * Groq free tier costs nothing -- and the dashboard then shows "Free tier".
 */
export function estimateCostUsd(
  promptTokens: number,
  completionTokens: number,
  env: Record<string, string | undefined> = process.env
): number {
  const input = positiveNumber(env.LLM_PRICE_INPUT_PER_M);
  const output = positiveNumber(env.LLM_PRICE_OUTPUT_PER_M);
  return (promptTokens * input + completionTokens * output) / 1_000_000;
}

export async function logUsage(entry: UsageEntry): Promise<void> {
  await prisma.$executeRawUnsafe(
    `INSERT INTO "UsageLog"
       (id, "userId", "conversationId", model, mode, cached, "promptTokens", "completionTokens",
        "tokensEstimated", "ttftMs", "latencyMs", "costUsd", "retrievedChunks", "groundingWarnings")
     VALUES ($1, $2, $3, $4, $5, $6, $7::int, $8::int, $9, $10::int, $11::int, $12::float8, $13::int, $14::int)`,
    randomUUID(),
    entry.userId,
    entry.conversationId,
    entry.model,
    entry.mode,
    entry.cached,
    entry.promptTokens,
    entry.completionTokens,
    entry.tokensEstimated,
    entry.ttftMs,
    entry.latencyMs,
    estimateCostUsd(entry.promptTokens, entry.completionTokens),
    entry.retrievedChunks,
    entry.groundingWarnings
  );
}

export interface UsageSummary {
  days: number;
  questions: number;
  cached: number;
  cacheHitRate: number; // 0..1
  avgTtftMs: number;
  avgLatencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  groundingWarnings: number;
  byMode: Array<{ mode: string; count: number }>;
}

interface SummaryRow {
  questions: number;
  cached: number;
  avg_ttft: number;
  avg_latency: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost: number;
  warnings: number;
}

export async function getUsageSummary(userId: string, days = 30): Promise<UsageSummary> {
  const [rows, modes] = await Promise.all([
    prisma.$queryRawUnsafe<SummaryRow[]>(
      `SELECT
         COUNT(*)::int AS questions,
         COALESCE(SUM(CASE WHEN cached THEN 1 ELSE 0 END), 0)::int AS cached,
         COALESCE(AVG("ttftMs"), 0)::float8 AS avg_ttft,
         COALESCE(AVG("latencyMs"), 0)::float8 AS avg_latency,
         COALESCE(SUM("promptTokens"), 0)::int AS prompt_tokens,
         COALESCE(SUM("completionTokens"), 0)::int AS completion_tokens,
         COALESCE(SUM("costUsd"), 0)::float8 AS cost,
         COALESCE(SUM("groundingWarnings"), 0)::int AS warnings
       FROM "UsageLog"
       WHERE "userId" = $1 AND "createdAt" > now() - ($2::int * interval '1 day')`,
      userId,
      days
    ),
    prisma.$queryRawUnsafe<Array<{ mode: string; count: number }>>(
      `SELECT mode, COUNT(*)::int AS count
       FROM "UsageLog"
       WHERE "userId" = $1 AND "createdAt" > now() - ($2::int * interval '1 day')
       GROUP BY mode ORDER BY count DESC`,
      userId,
      days
    ),
  ]);

  const r = rows[0];
  const questions = r?.questions ?? 0;
  return {
    days,
    questions,
    cached: r?.cached ?? 0,
    cacheHitRate: questions > 0 ? (r?.cached ?? 0) / questions : 0,
    avgTtftMs: r?.avg_ttft ?? 0,
    avgLatencyMs: r?.avg_latency ?? 0,
    promptTokens: r?.prompt_tokens ?? 0,
    completionTokens: r?.completion_tokens ?? 0,
    costUsd: r?.cost ?? 0,
    groundingWarnings: r?.warnings ?? 0,
    byMode: modes,
  };
}

/** "0.8 s" / "850 ms" for the dashboard. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "–";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

export function formatCost(usd: number): string {
  if (!(usd > 0)) return "Free tier";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}
