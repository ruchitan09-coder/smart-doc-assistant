// Raw-SQL helpers for the pgvector column, since Prisma's query builder
// doesn't natively support inserting/querying `vector` type values.
import { prisma } from "./prisma";
import { buildTsQuery, reciprocalRankFusion } from "./retrieval";

function toVectorLiteral(embedding: number[]): string {
  // pgvector accepts a string literal like '[0.1,0.2,0.3]'
  return `[${embedding.join(",")}]`;
}

export async function saveChunkEmbedding(chunkId: string, embedding: number[]) {
  const literal = toVectorLiteral(embedding);
  await prisma.$executeRawUnsafe(
    `UPDATE "DocumentChunk" SET embedding = $1::vector WHERE id = $2`,
    literal,
    chunkId
  );
}

const EMBEDDING_BATCH_SIZE = 50;

/**
 * Saves many embeddings with one UPDATE per batch instead of one per chunk.
 * `chunkIds[i]` receives `embeddings[i]`.
 */
export async function saveChunkEmbeddings(chunkIds: string[], embeddings: number[][]) {
  if (chunkIds.length !== embeddings.length) {
    throw new Error("chunkIds and embeddings must have the same length");
  }

  for (let i = 0; i < chunkIds.length; i += EMBEDDING_BATCH_SIZE) {
    const ids = chunkIds.slice(i, i + EMBEDDING_BATCH_SIZE);
    const literals = embeddings.slice(i, i + EMBEDDING_BATCH_SIZE).map(toVectorLiteral);

    await prisma.$executeRawUnsafe(
      `UPDATE "DocumentChunk" AS dc
       SET embedding = v.emb::vector
       FROM unnest($1::text[], $2::text[]) AS v(id, emb)
       WHERE dc.id = v.id`,
      ids,
      literals
    );
  }
}

export interface RetrievedChunk {
  id: string;
  documentId: string;
  content: string;
  pageNumber: number | null;
  chunkIndex: number;
  fileName: string;
  distance: number;
}

const MAX_TOP_K = 20;

// Cosine-distance nearest-neighbor search, restricted to a set of document
// IDs the caller is allowed to see (enforces "users only access their own
// documents" at the query level, in addition to Postgres RLS).
//
// - Only chunks of documents whose processing finished (READY) are searched,
//   so a half-processed or failed document can never be retrieved.
// - `maxDistance` (optional) drops chunks that are too far from the query.
//   Cosine distance is 0 (identical) .. 2 (opposite). Leave it undefined to
//   always get the nearest `topK` chunks (what global search wants); pass a
//   value to let chat say "not found" for unrelated questions.
export async function findRelevantChunks(
  queryEmbedding: number[],
  documentIds: string[],
  topK = 5,
  maxDistance?: number
): Promise<RetrievedChunk[]> {
  if (documentIds.length === 0) return [];

  const safeTopK = Math.min(Math.max(Math.floor(topK), 1), MAX_TOP_K);
  const params: unknown[] = [toVectorLiteral(queryEmbedding), documentIds, safeTopK];

  let distanceClause = "";
  if (maxDistance !== undefined) {
    params.push(Math.min(Math.max(maxDistance, 0), 2));
    distanceClause = `AND (dc.embedding <=> $1::vector) <= $${params.length}::float8`;
  }

  const rows = await prisma.$queryRawUnsafe<RetrievedChunk[]>(
    `
    SELECT
      dc.id,
      dc."documentId",
      dc.content,
      dc."pageNumber",
      dc."chunkIndex",
      d."fileName",
      (dc.embedding <=> $1::vector) AS distance
    FROM "DocumentChunk" dc
    JOIN "Document" d ON d.id = dc."documentId"
    WHERE dc."documentId" = ANY($2::text[])
      AND d."processingStatus" = 'READY'
      AND dc.embedding IS NOT NULL
      ${distanceClause}
    ORDER BY dc.embedding <=> $1::vector
    LIMIT $3
    `,
    ...params
  );

  return rows;
}

/**
 * Evenly spaced chunks from the start to the end of each document, for broad
 * questions ("summarize this document") that semantic search can't answer.
 * Roughly `totalBudget` chunks are returned, split across the documents, in
 * reading order. Only READY documents are used.
 */
export async function findOverviewChunks(
  documentIds: string[],
  totalBudget = 12
): Promise<RetrievedChunk[]> {
  if (documentIds.length === 0) return [];

  const perDoc = Math.max(3, Math.floor(totalBudget / documentIds.length));
  const limit = perDoc * documentIds.length;

  // For each document: keep every Nth chunk, where N = ceil(total / perDoc),
  // which leaves at most `perDoc` chunks spread across the whole document.
  return prisma.$queryRawUnsafe<RetrievedChunk[]>(
    `
    SELECT
      t.id,
      t."documentId",
      t.content,
      t."pageNumber",
      t."chunkIndex",
      t."fileName",
      0::float8 AS distance
    FROM (
      SELECT
        dc.id,
        dc."documentId",
        dc.content,
        dc."pageNumber",
        dc."chunkIndex",
        d."fileName",
        ROW_NUMBER() OVER (PARTITION BY dc."documentId" ORDER BY dc."chunkIndex") AS rn,
        COUNT(*) OVER (PARTITION BY dc."documentId") AS total
      FROM "DocumentChunk" dc
      JOIN "Document" d ON d.id = dc."documentId"
      WHERE dc."documentId" = ANY($1::text[])
        AND d."processingStatus" = 'READY'
    ) t
    WHERE (t.rn - 1) % GREATEST(1, CEIL(t.total::float8 / $2::int)::int) = 0
    ORDER BY t."documentId", t."chunkIndex"
    LIMIT $3::int
    `,
    documentIds,
    perDoc,
    limit
  );
}

// ---------------------------------------------------------------------------
// Hybrid search: semantic (pgvector) + keyword (Postgres full-text), merged
// with Reciprocal Rank Fusion. See src/lib/retrieval.ts for why.
// ---------------------------------------------------------------------------

export interface HybridChunk extends RetrievedChunk {
  rrfScore: number;
  fromSemantic: boolean;
  fromKeyword: boolean;
}

const HYBRID_POOL = 20; // candidates taken from EACH list before fusion
const MAX_HYBRID_LIMIT = 30;

/**
 * Full-text matches for a tsquery built by buildTsQuery(). Each row also
 * carries its semantic distance, so downstream code can judge relevance the
 * same way for chunks that came from either list.
 */
async function findKeywordChunks(
  tsQuery: string,
  queryEmbedding: number[],
  documentIds: string[],
  limit: number
): Promise<RetrievedChunk[]> {
  return prisma.$queryRawUnsafe<RetrievedChunk[]>(
    `
    SELECT
      dc.id,
      dc."documentId",
      dc.content,
      dc."pageNumber",
      dc."chunkIndex",
      d."fileName",
      (CASE WHEN dc.embedding IS NULL THEN 1 ELSE dc.embedding <=> $3::vector END)::float8 AS distance
    FROM "DocumentChunk" dc
    JOIN "Document" d ON d.id = dc."documentId"
    WHERE dc."documentId" = ANY($2::text[])
      AND d."processingStatus" = 'READY'
      AND to_tsvector('english', dc.content) @@ to_tsquery('english', $1)
    ORDER BY ts_rank_cd(to_tsvector('english', dc.content), to_tsquery('english', $1)) DESC
    LIMIT $4::int
    `,
    tsQuery,
    documentIds,
    toVectorLiteral(queryEmbedding),
    limit
  );
}

export async function hybridSearchChunks(
  question: string,
  queryEmbedding: number[],
  documentIds: string[],
  options: { limit?: number; pool?: number } = {}
): Promise<HybridChunk[]> {
  if (documentIds.length === 0) return [];

  const limit = Math.min(Math.max(Math.floor(options.limit ?? 12), 1), MAX_HYBRID_LIMIT);
  const pool = Math.min(Math.max(Math.floor(options.pool ?? HYBRID_POOL), 1), MAX_TOP_K);
  const tsQuery = buildTsQuery(question);

  const [semantic, keyword] = await Promise.all([
    findRelevantChunks(queryEmbedding, documentIds, pool),
    tsQuery ? findKeywordChunks(tsQuery, queryEmbedding, documentIds, pool) : Promise.resolve([] as RetrievedChunk[]),
  ]);

  const semanticIds = new Set(semantic.map((c) => c.id));
  const keywordIds = new Set(keyword.map((c) => c.id));

  return reciprocalRankFusion([semantic, keyword])
    .slice(0, limit)
    .map((c) => ({ ...c, fromSemantic: semanticIds.has(c.id), fromKeyword: keywordIds.has(c.id) }));
}

/**
 * Hybrid search run separately for each selected document, so that a
 * comparison question gets evidence from EVERY document instead of having the
 * single best-matching document fill all the slots.
 */
export async function hybridSearchPerDocument(
  question: string,
  queryEmbedding: number[],
  documentIds: string[],
  perDocument = 3
): Promise<HybridChunk[]> {
  const perDoc = await Promise.all(
    documentIds.map((id) => hybridSearchChunks(question, queryEmbedding, [id], { limit: perDocument }))
  );
  return perDoc.flat();
}
