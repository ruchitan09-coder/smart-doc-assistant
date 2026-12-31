import { Card } from "@/components/ui/card";
import { formatCost, formatDuration, type UsageSummary } from "@/lib/usage";

const MODE_LABELS: Record<string, string> = {
  hybrid: "Hybrid search",
  vector: "Vector search",
  overview: "Whole-document overview",
  comparison: "Multi-document comparison",
  agent: "Agent (tool calling)",
  smalltalk: "Conversation",
  cache: "Instant (cached)",
};

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-xl font-semibold text-brand-500">{value}</p>
      {hint && <p className="text-xs text-gray-400">{hint}</p>}
    </div>
  );
}

/**
 * Observability for the chatbot: how many questions were answered, how fast,
 * how many came from the cache, tokens used and (if prices are configured) cost.
 * Data comes from the UsageLog table (src/lib/usage.ts).
 */
export function UsageCard({ usage }: { usage: UsageSummary | null }) {
  const hasData = usage !== null && usage.questions > 0;

  return (
    <Card className="p-6">
      <h2 className="font-semibold mb-4">
        AI usage <span className="text-sm font-normal text-gray-400">· last {usage?.days ?? 30} days</span>
      </h2>

      {!hasData ? (
        <p className="text-sm text-gray-500">
          No questions answered yet. Ask something in a document chat and the numbers will appear here.
        </p>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <Stat label="Questions answered" value={String(usage.questions)} />
            <Stat
              label="Answered from cache"
              value={`${Math.round(usage.cacheHitRate * 100)}%`}
              hint={`${usage.cached} of ${usage.questions}`}
            />
            <Stat label="Avg. time to first word" value={formatDuration(usage.avgTtftMs)} hint="live answers" />
            <Stat label="Avg. full answer" value={formatDuration(usage.avgLatencyMs)} />
            <Stat
              label="Tokens used"
              value={(usage.promptTokens + usage.completionTokens).toLocaleString()}
              hint={`${usage.promptTokens.toLocaleString()} in · ${usage.completionTokens.toLocaleString()} out (approx.)`}
            />
            <Stat label="Estimated cost" value={formatCost(usage.costUsd)} />
            <Stat
              label="Answers flagged"
              value={String(usage.groundingWarnings)}
              hint="unsupported figures or citations"
            />
          </div>

          {usage.byMode.length > 0 && (
            <div>
              <p className="text-xs text-gray-500 mb-2">How answers were found</p>
              <div className="flex flex-wrap gap-2">
                {usage.byMode.map((m) => (
                  <span
                    key={m.mode}
                    className="rounded-full bg-gray-100 dark:bg-gray-800 px-3 py-1 text-xs text-gray-600 dark:text-gray-300"
                  >
                    {MODE_LABELS[m.mode] ?? m.mode} · {m.count}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
