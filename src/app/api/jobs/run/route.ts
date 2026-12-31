import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isValidCronRequest } from "@/lib/cron-auth";
import {
  processDocument,
  markDocumentFailed,
  DocumentBusyError,
  NonRetryableProcessingError,
} from "@/lib/process-document";

export const runtime = "nodejs";
export const maxDuration = 60;

// Each job loads the embedding model and may run OCR, so keep batches small
// and stop starting new jobs once most of the 60s function budget is used.
const MAX_JOBS_PER_RUN = 2;
const TIME_BUDGET_MS = 40_000;
const STALE_LOCK_MINUTES = 10; // a RUNNING job with no update in this long is assumed crashed and reclaimable
const BUSY_RETRY_MINUTES = 2; // when another run is already processing the document

// GET|POST /api/jobs/run
// Background worker: claims a small batch of due ProcessingJob rows and
// runs the pipeline for each. Meant to be called periodically -- either by
// Vercel Cron (see vercel.json, which calls GET) or any external scheduler
// (e.g. cron-job.org) every few minutes. This is what actually makes
// processing retryable: if the immediate attempt in
// /api/documents/:id/process fails or the serverless function is killed
// mid-run, the job stays PENDING (or a stale RUNNING) and gets picked up
// here with backoff, up to maxAttempts.
//
// Auth: `Authorization: Bearer <CRON_SECRET>` is always required (Vercel Cron
// sends it automatically once CRON_SECRET is set on the project).
async function runJobs(request: Request) {
  if (!isValidCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const startedAt = Date.now();
  const staleThreshold = new Date(Date.now() - STALE_LOCK_MINUTES * 60 * 1000);

  // Claim due jobs: PENDING jobs whose nextRunAt has passed, or RUNNING
  // jobs whose lock has gone stale (the worker that claimed them presumably
  // crashed). One job per document at a time is enough for this app's scale.
  const claimable = await prisma.processingJob.findMany({
    where: {
      OR: [
        { status: "PENDING", nextRunAt: { lte: new Date() } },
        { status: "RUNNING", lockedAt: { lte: staleThreshold } },
      ],
    },
    orderBy: { nextRunAt: "asc" },
    take: MAX_JOBS_PER_RUN,
  });

  const results = [];

  for (const job of claimable) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) break; // leave the rest for the next run

    // Re-claim atomically: only proceed if the job is still exactly as we
    // read it. For a stale RUNNING job that includes the same lockedAt, so
    // two overlapping runs can't both take over the same stale job.
    const claim = await prisma.processingJob.updateMany({
      where: {
        id: job.id,
        status: job.status,
        ...(job.status === "RUNNING" ? { lockedAt: job.lockedAt } : {}),
      },
      data: { status: "RUNNING", lockedAt: new Date() },
    });
    if (claim.count === 0) continue; // another worker run beat us to it

    try {
      const result = await processDocument(job.documentId);
      await prisma.processingJob.update({
        where: { id: job.id },
        data: { status: "DONE", lockedAt: null, lastError: null },
      });
      results.push({ jobId: job.id, documentId: job.documentId, status: "done", ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown processing error";

      // Someone else (e.g. the instant trigger after upload) is already
      // processing this document. That's not a failure: don't spend a retry
      // attempt, just look again shortly.
      if (err instanceof DocumentBusyError) {
        await prisma.processingJob.update({
          where: { id: job.id },
          data: {
            status: "PENDING",
            lockedAt: null,
            nextRunAt: new Date(Date.now() + BUSY_RETRY_MINUTES * 60 * 1000),
          },
        });
        results.push({ jobId: job.id, documentId: job.documentId, status: "skipped_busy" });
        continue;
      }

      const attempts = job.attempts + 1;
      const retryable = !(err instanceof NonRetryableProcessingError);

      if (!retryable || attempts >= job.maxAttempts) {
        await prisma.processingJob.update({
          where: { id: job.id },
          data: { status: "FAILED", attempts, lockedAt: null, lastError: message },
        });
        // processDocument already marks the document FAILED; this is a
        // harmless safety net for failures that happened outside it.
        await markDocumentFailed(job.documentId, err).catch(() => {});
        results.push({ jobId: job.id, documentId: job.documentId, status: "failed", error: message });
      } else {
        // Exponential backoff: 1 min, 4 min, 9 min, ... before the next attempt.
        const backoffMinutes = attempts * attempts;
        await prisma.processingJob.update({
          where: { id: job.id },
          data: {
            status: "PENDING",
            attempts,
            lockedAt: null,
            lastError: message,
            nextRunAt: new Date(Date.now() + backoffMinutes * 60 * 1000),
          },
        });
        results.push({
          jobId: job.id,
          documentId: job.documentId,
          status: "retry_scheduled",
          attempts,
          error: message,
        });
      }
    }
  }

  return NextResponse.json({ claimed: claimable.length, results });
}

// Vercel Cron invokes cron paths with GET.
export async function GET(request: Request) {
  return runJobs(request);
}

// Kept so existing POST callers (e.g. an external scheduler) keep working.
export async function POST(request: Request) {
  return runJobs(request);
}
