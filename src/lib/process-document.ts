import { v4 as uuidv4 } from "uuid";
import { createAdminClient } from "@/lib/supabase/server";
import { prisma } from "@/lib/prisma";
import { extractText } from "@/lib/extract";
import { chunkPages, chunkText, type PageChunk } from "@/lib/chunk";
import { embedTexts } from "@/lib/embeddings";
import { saveChunkEmbeddings } from "@/lib/vector";
import { classifyAndStoreDocument } from "@/lib/classify-document";

/**
 * A document stuck in PROCESSING for longer than this is assumed to belong to
 * a crashed/killed run (serverless functions here are capped at 60s) and may
 * be claimed again.
 */
export const DOCUMENT_STALE_MINUTES = 5;

/** Another run is already processing this document. Not a real failure. */
export class DocumentBusyError extends Error {
  constructor() {
    super("Document is already being processed");
    this.name = "DocumentBusyError";
  }
}

/**
 * A failure that retrying cannot fix (e.g. the file simply contains no
 * readable text). The job worker marks the job FAILED immediately instead of
 * burning all its retry attempts.
 */
export class NonRetryableProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableProcessingError";
  }
}

export interface ProcessResult {
  chunks: number;
  pageCount: number | null;
  /** True when the document was already READY and nothing was re-run. */
  alreadyProcessed?: boolean;
}

// OCR on a blank or almost blank picture still returns stray symbols ("47:Ai, ="),
// which would make an image look READY but be useless in chat. An image needs at
// least this many letters/digits to count as having readable text.
const IMAGE_TYPES = new Set(["png", "jpg", "jpeg"]);
const MIN_IMAGE_TEXT_CHARS = 8;

function noTextMessage(fileType: string): string {
  if (fileType === "pdf") {
    return "No searchable text was found in this PDF. If it is a scan, upload the pages as PNG/JPG images so they can be read with OCR.";
  }
  if (fileType === "png" || fileType === "jpg" || fileType === "jpeg") {
    return "No text could be read from this image. Try a clearer, higher-resolution image.";
  }
  return "No searchable text was found in this document.";
}

/**
 * The full extract -> chunk -> embed -> store pipeline for one document.
 * Called from the manual/immediate route (/api/documents/:id/process) and
 * from the background job worker (/api/jobs/run).
 *
 * Concurrency: the document row itself is the lock. The first thing this does
 * is an atomic "claim" (UPDATE ... WHERE status is claimable), so two callers
 * can never process the same document at once -- the loser gets
 * DocumentBusyError and must NOT mark the document failed.
 *
 * A document only becomes READY after its chunks AND embeddings are saved.
 *
 * On failure (after a successful claim) this marks the document FAILED itself
 * and rethrows, so callers only need to decide about retries.
 */
export async function processDocument(documentId: string): Promise<ProcessResult> {
  const document = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });

  const staleBefore = new Date(Date.now() - DOCUMENT_STALE_MINUTES * 60 * 1000);
  const claimed = await prisma.document.updateMany({
    where: {
      id: documentId,
      OR: [
        { processingStatus: { in: ["UPLOADING", "FAILED"] } },
        { processingStatus: "PROCESSING", updatedAt: { lte: staleBefore } },
      ],
    },
    data: { processingStatus: "PROCESSING", errorMessage: null },
  });

  if (claimed.count === 0) {
    const current = await prisma.document.findUnique({
      where: { id: documentId },
      select: { processingStatus: true, pageCount: true },
    });
    if (!current) throw new NonRetryableProcessingError("Document no longer exists");
    if (current.processingStatus === "READY") {
      const chunks = await prisma.documentChunk.count({ where: { documentId } });
      return { chunks, pageCount: current.pageCount, alreadyProcessed: true };
    }
    throw new DocumentBusyError();
  }

  let wroteChunks = false;
  try {
    const admin = createAdminClient();
    const { data: fileData, error: downloadError } = await admin.storage
      .from(process.env.SUPABASE_STORAGE_BUCKET ?? "documents")
      .download(document.storagePath);

    if (downloadError || !fileData) {
      throw new Error(downloadError?.message ?? "Could not download file from storage");
    }

    const buffer = Buffer.from(await fileData.arrayBuffer());
    const extracted = await extractText(buffer, document.fileType);

    if (
      IMAGE_TYPES.has(document.fileType) &&
      (extracted.text.match(/[A-Za-z0-9]/g)?.length ?? 0) < MIN_IMAGE_TEXT_CHARS
    ) {
      throw new NonRetryableProcessingError(noTextMessage(document.fileType));
    }

    // Only PDFs have real page boundaries; for DOCX/TXT/images a "page 1"
    // label would be misleading in citations, so those chunks get no page.
    const chunks: PageChunk[] = extracted.hasRealPages
      ? chunkPages(extracted.pages)
      : chunkText(extracted.text).map((content) => ({ content, pageNumber: null }));

    if (chunks.length === 0) {
      // Never mark such a document READY: it would look fine but could not
      // answer anything.
      throw new NonRetryableProcessingError(noTextMessage(document.fileType));
    }

    const embeddings = await embedTexts(chunks.map((c) => c.content));
    const chunkIds = chunks.map(() => uuidv4());

    // Replace any chunks left over from an earlier attempt, atomically.
    wroteChunks = true;
    await prisma.$transaction([
      prisma.documentChunk.deleteMany({ where: { documentId } }),
      prisma.documentChunk.createMany({
        data: chunks.map((c, i) => ({
          id: chunkIds[i],
          documentId,
          chunkIndex: i,
          content: c.content,
          pageNumber: c.pageNumber,
        })),
      }),
    ]);

    await saveChunkEmbeddings(chunkIds, embeddings);

    await prisma.document.update({
      where: { id: documentId },
      data: {
        processingStatus: "READY",
        pageCount: extracted.pageCount ?? null,
        errorMessage: null,
      },
    });

    // Best-effort: classification failing should never fail the
    // already-successful processing pipeline or trigger a pipeline retry.
    classifyAndStoreDocument(documentId).catch(() => {});

    return { chunks: chunkIds.length, pageCount: extracted.pageCount ?? null };
  } catch (err) {
    // Don't leave searchable-looking leftovers from a half-finished run.
    if (wroteChunks) {
      await prisma.documentChunk.deleteMany({ where: { documentId } }).catch(() => {});
    }
    await markDocumentFailed(documentId, err).catch(() => {});
    throw err;
  }
}

/** Records a pipeline failure on the Document row. */
export async function markDocumentFailed(documentId: string, err: unknown) {
  await prisma.document.update({
    where: { id: documentId },
    data: {
      processingStatus: "FAILED",
      errorMessage: err instanceof Error ? err.message : "Unknown processing error",
    },
  });
}
