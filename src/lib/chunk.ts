// Splits extracted document text into overlapping chunks for embedding.
export const CHUNK_SIZE = 1000;
export const CHUNK_OVERLAP = 150;

export interface PageText {
  pageNumber: number;
  text: string;
}

export interface PageChunk {
  content: string;
  pageNumber: number | null;
}

/**
 * Guards against settings that would make the sliding window stall or loop
 * forever (e.g. overlap >= chunkSize means the window never advances).
 */
function validateChunkOptions(chunkSize: number, overlap: number) {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new Error("chunkSize must be a positive integer");
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
    throw new Error("overlap must be an integer >= 0 and < chunkSize");
  }
}

export function chunkText(
  text: string,
  chunkSize = CHUNK_SIZE,
  overlap = CHUNK_OVERLAP
): string[] {
  validateChunkOptions(chunkSize, overlap);

  const cleaned = text.trim();
  if (!cleaned) return [];

  const chunks: string[] = [];
  const step = chunkSize - overlap;
  let start = 0;
  while (start < cleaned.length) {
    const end = start + chunkSize;
    chunks.push(cleaned.slice(start, end));
    // Once a chunk reaches the end of the text, stop -- otherwise the loop
    // would emit one more chunk made up entirely of the previous overlap.
    if (end >= cleaned.length) break;
    start += step;
  }
  return chunks;
}

/**
 * Chunks each page separately so every chunk keeps the page it came from.
 * Chunk text never spans a page boundary; that is the trade-off for being
 * able to cite an exact page.
 */
export function chunkPages(
  pages: PageText[],
  chunkSize = CHUNK_SIZE,
  overlap = CHUNK_OVERLAP
): PageChunk[] {
  validateChunkOptions(chunkSize, overlap);

  const result: PageChunk[] = [];
  for (const page of pages) {
    for (const content of chunkText(page.text, chunkSize, overlap)) {
      result.push({ content, pageNumber: page.pageNumber });
    }
  }
  return result;
}
