// Semantic cache: when a user asks (almost) the same first question about the
// same documents again, the stored answer is replayed instead of retrieving
// passages and calling the language model. That makes repeat questions
// instant, and spares the free-tier rate limit.
//
// Safety rules, so a cached answer is never wrong or leaked:
//  * scoped to ONE user (ownerId) -- never shared between accounts;
//  * scoped to the exact document set AND each document's last-modified time
//    (docKey), so re-processing, renaming, adding or removing a document
//    stops the old answers from matching;
//  * only used for the FIRST question of a conversation, because a follow-up's
//    meaning depends on earlier messages;
//  * only near-identical questions match (cosine similarity >= 0.96);
//  * entries expire after 7 days.
//
// All access is raw SQL (the embedding column is a pgvector type).

import { randomUUID } from "node:crypto";
import { prisma } from "./prisma";

/** Cosine distance below which two questions are treated as the same (similarity >= 0.96). */
export const CACHE_MAX_DISTANCE = 0.04;
export const CACHE_TTL_DAYS = 7;

export interface CachedSource {
  sourceNumber?: number;
  chunkId: string;
  documentId: string;
  fileName: string;
  pageNumber: number | null;
  excerpt: string;
}

export interface CachedAnswer {
  answer: string;
  sources: CachedSource[];
  followUps: string[];
  distance: number;
}

export { makeDocKey, CACHE_VERSION } from "./doc-key";

function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}

export async function lookupCache(
  ownerId: string,
  docKey: string,
  questionEmbedding: number[]
): Promise<CachedAnswer | null> {
  const rows = await prisma.$queryRawUnsafe<
    Array<{ id: string; answer: string; sources: unknown; followUps: unknown; distance: number }>
  >(
    `SELECT id, answer, sources, "followUps", (embedding <=> $3::vector)::float8 AS distance
     FROM "SemanticCacheEntry"
     WHERE "ownerId" = $1
       AND "docKey" = $2
       AND embedding IS NOT NULL
       AND "createdAt" > now() - ($4::int * interval '1 day')
     ORDER BY embedding <=> $3::vector
     LIMIT 1`,
    ownerId,
    docKey,
    toVectorLiteral(questionEmbedding),
    CACHE_TTL_DAYS
  );

  const hit = rows[0];
  if (!hit || hit.distance > CACHE_MAX_DISTANCE) return null;

  // Bookkeeping only; a failure here must not lose the hit.
  prisma
    .$executeRawUnsafe(
      `UPDATE "SemanticCacheEntry" SET "hitCount" = "hitCount" + 1, "lastHitAt" = now() WHERE id = $1`,
      hit.id
    )
    .catch(() => {});

  return {
    answer: hit.answer,
    sources: Array.isArray(hit.sources) ? (hit.sources as CachedSource[]) : [],
    followUps: Array.isArray(hit.followUps) ? (hit.followUps as string[]) : [],
    distance: hit.distance,
  };
}

export async function storeCache(entry: {
  ownerId: string;
  docKey: string;
  question: string;
  questionEmbedding: number[];
  answer: string;
  sources: CachedSource[];
  followUps: string[];
}): Promise<void> {
  await prisma.$executeRawUnsafe(
    `INSERT INTO "SemanticCacheEntry" (id, "ownerId", "docKey", question, embedding, answer, sources, "followUps")
     VALUES ($1, $2, $3, $4, $5::vector, $6, $7::jsonb, $8::jsonb)`,
    randomUUID(),
    entry.ownerId,
    entry.docKey,
    entry.question.slice(0, 1000),
    toVectorLiteral(entry.questionEmbedding),
    entry.answer,
    JSON.stringify(entry.sources),
    JSON.stringify(entry.followUps)
  );

  // Keep the table small: anything older than 30 days is dead weight.
  await prisma
    .$executeRawUnsafe(
      `DELETE FROM "SemanticCacheEntry" WHERE "ownerId" = $1 AND "createdAt" < now() - interval '30 days'`,
      entry.ownerId
    )
    .catch(() => {});
}
