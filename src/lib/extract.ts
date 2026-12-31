// Extracts raw text from an uploaded file buffer, based on its type.
//
// Besides the combined `text`, this also returns `pages`, so the pipeline can
// keep the page number on each chunk and chat citations can point at a page.
// Formats without real pages (DOCX, TXT, images) are returned as page 1 --
// callers should only show page numbers for PDFs (see `hasRealPages`).

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export interface ExtractedDocument {
  text: string;
  pages: ExtractedPage[];
  pageCount?: number;
  /** True only when the format has genuine page boundaries (PDF). */
  hasRealPages: boolean;
}

function singlePage(text: string): ExtractedPage[] {
  return [{ pageNumber: 1, text }];
}

export async function extractText(
  buffer: Buffer,
  fileType: string
): Promise<ExtractedDocument> {
  switch (fileType) {
    case "pdf": {
      const pdfParse = (await import("pdf-parse")).default;
      const pages: ExtractedPage[] = [];

      // pdf-parse calls pagerender once per page, in order, and silently
      // treats a page whose render throws as empty. This reproduces
      // pdf-parse's default text layout (new line whenever the Y position
      // changes) but records each page separately. The page number comes from
      // the page itself (pageIndex is 0-based) rather than a running counter,
      // so one unreadable page can't shift the numbering of the pages after it.
      const result = await pdfParse(buffer, {
        pagerender: async (pageData: any) => {
          const textContent = await pageData.getTextContent({
            normalizeWhitespace: false,
            disableCombineTextItems: false,
          });
          let lastY: number | undefined;
          let pageText = "";
          for (const item of textContent.items) {
            const y = item.transform[5];
            if (lastY === undefined || lastY === y) {
              pageText += item.str;
            } else {
              pageText += "\n" + item.str;
            }
            lastY = y;
          }
          const pageNumber =
            typeof pageData.pageIndex === "number" ? pageData.pageIndex + 1 : pages.length + 1;
          pages.push({ pageNumber, text: pageText.trim() });
          return pageText;
        },
      });

      const nonEmpty = pages.filter((p) => p.text.length > 0);
      return {
        text: nonEmpty.map((p) => p.text).join("\n\n"),
        pages: nonEmpty,
        pageCount: result.numpages,
        hasRealPages: true,
      };
    }
    case "docx": {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ buffer });
      const text = result.value.trim();
      return { text, pages: singlePage(text), hasRealPages: false };
    }
    case "txt": {
      const text = buffer.toString("utf-8").trim();
      return { text, pages: singlePage(text), hasRealPages: false };
    }
    case "png":
    case "jpg":
    case "jpeg": {
      const text = await extractTextFromImage(buffer);
      return { text, pages: singlePage(text), hasRealPages: false };
    }
    default:
      throw new Error(`Unsupported file type: ${fileType}`);
  }
}

// OCR via tesseract.js -- pure JS/WASM, runs in-process like the embedding
// model, no external API or paid service required. A fresh worker is
// created per call rather than kept as a long-lived singleton: this app
// runs on serverless functions, where "long-lived" doesn't mean much and a
// leftover worker from a previous invocation can't be reused anyway.
//
// Why this is wrapped so carefully: tesseract.js reports a worker failure
// (language data can't be downloaded, worker file missing, ...) by THROWING
// from inside its own message handler unless an `errorHandler` is given.
// That error can't be caught with try/catch, the awaited call never
// settles, and the document would sit in "Processing" forever. So we:
//   1. pass an errorHandler that turns such failures into a normal rejection,
//   2. put a hard time limit on both loading and recognizing.
//
// An OCR *error* is deliberately thrown (not swallowed into empty text):
// the pipeline treats "OCR crashed" as a retryable failure, and treats
// "OCR ran fine but found no text" as a separate, non-retryable outcome.
const OCR_LOAD_TIMEOUT_MS = 30_000; // first run downloads the English language data (~10 MB)
const OCR_RECOGNIZE_TIMEOUT_MS = 40_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function extractTextFromImage(buffer: Buffer): Promise<string> {
  const { createWorker } = await import("tesseract.js");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { mkdirSync } = await import("node:fs");

  // Language data is cached here. The project folder is read-only on Vercel
  // (only the temp directory is writable), and locally this keeps a stray
  // eng.traineddata file out of the project root.
  const cachePath = join(tmpdir(), "smart-doc-tesseract");
  mkdirSync(cachePath, { recursive: true });

  let rejectOnWorkerError: (error: Error) => void = () => {};
  const workerFailed = new Promise<never>((_, reject) => {
    rejectOnWorkerError = reject;
  });
  workerFailed.catch(() => {}); // avoids an "unhandled rejection" if nothing is racing it any more

  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  try {
    worker = await withTimeout(
      Promise.race([
        createWorker("eng", 1, {
          cachePath,
          errorHandler: (err: unknown) =>
            rejectOnWorkerError(new Error(`OCR engine error: ${String(err)}`)),
        }),
        workerFailed,
      ]),
      OCR_LOAD_TIMEOUT_MS,
      "OCR engine did not start in time (could not load language data -- check your internet connection)"
    );

    const result = await withTimeout(
      Promise.race([worker.recognize(buffer), workerFailed]),
      OCR_RECOGNIZE_TIMEOUT_MS,
      "OCR took too long to read this image"
    );
    return result.data.text.trim();
  } catch (err) {
    console.error("OCR extraction failed:", err);
    throw new Error(
      err instanceof Error && err.message ? err.message : "OCR failed while reading the image"
    );
  } finally {
    // Never let a stuck worker keep the request alive.
    await worker?.terminate().catch(() => {});
  }
}
