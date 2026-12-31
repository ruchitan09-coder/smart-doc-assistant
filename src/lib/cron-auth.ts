// Authorization for the background worker endpoint (/api/jobs/run).
//
// Vercel Cron automatically sends `Authorization: Bearer <CRON_SECRET>` when
// a CRON_SECRET environment variable is set on the project, and any external
// scheduler (cron-job.org, GitHub Actions, ...) can send the same header.
// The presence of a header such as `x-vercel-cron` is deliberately NOT
// trusted: it is a plain header that any caller could add.
import { timingSafeEqual } from "node:crypto";

export function isValidCronRequest(
  request: Request,
  secret: string | undefined = process.env.CRON_SECRET
): boolean {
  if (!secret) return false; // fail closed when the secret is not configured

  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);

  // timingSafeEqual throws on different lengths, so compare lengths first.
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
