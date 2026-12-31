// Retrieval evaluation: does hybrid search actually find the right passages
// more often than vector-only search on YOUR documents?
//
// For every question in eval/cases.json it runs each retriever and checks
// whether a passage containing the expected facts appears in the top K.
// Reports Recall@K and MRR per retriever, prints a table, and writes
// eval/results.json -- so any number you quote on a resume is one you measured.
//
// Needs: the documents uploaded and READY in your database, DATABASE_URL in .env.
// Optional: set RERANKER=local to add a "hybrid + rerank" row.
// Run:      npm run eval:rag      (details in eval/README.md)

import { afterAll, describe, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { prisma } from "@/lib/prisma";
import { embedQuery } from "@/lib/embeddings";
import { findRelevantChunks, hybridSearchChunks } from "@/lib/vector";
import { rerankChunks, isRerankerEnabled } from "@/lib/rerank";
import { scoreRetriever, type EvalCase, type RetrieverScore } from "@/lib/rag-metrics";

const CASES_PATH = "eval/cases.json";
const K = Number(process.env.EVAL_K) > 0 ? Number(process.env.EVAL_K) : 6;

afterAll(async () => {
  await prisma.$disconnect();
});

describe("retrieval evaluation", () => {
  it("compares vector-only, hybrid and hybrid + rerank", async () => {
    if (!existsSync(CASES_PATH)) {
      console.log(
        `\nNo ${CASES_PATH} found. Copy eval/cases.example.json to ${CASES_PATH}, edit it to match your uploaded documents, and run again.\n`
      );
      return;
    }

    const cases: EvalCase[] = JSON.parse(readFileSync(CASES_PATH, "utf8"));
    if (!Array.isArray(cases) || cases.length === 0) throw new Error(`${CASES_PATH} must be a non-empty array`);

    const names = [...new Set(cases.map((c) => c.documentFileName))];
    const documents = await prisma.document.findMany({
      where: { fileName: { in: names }, processingStatus: "READY" },
      select: { id: true, fileName: true },
    });
    const idsByName = new Map<string, string[]>();
    for (const d of documents) idsByName.set(d.fileName, [...(idsByName.get(d.fileName) ?? []), d.id]);
    const missing = names.filter((n) => !idsByName.has(n));
    if (missing.length > 0) {
      throw new Error(`These documents are not READY in the database: ${missing.join(", ")}. Check the file names in ${CASES_PATH}.`);
    }

    // One embedding per question, shared by all retrievers.
    const embeddings = new Map<string, number[]>();
    async function embed(question: string) {
      if (!embeddings.has(question)) embeddings.set(question, await embedQuery(question));
      return embeddings.get(question)!;
    }

    const retrievers: Record<string, (c: EvalCase) => Promise<Array<{ content: string }>>> = {
      "vector only": async (c) => findRelevantChunks(await embed(c.question), idsByName.get(c.documentFileName)!, K),
      "hybrid (RRF)": async (c) =>
        hybridSearchChunks(c.question, await embed(c.question), idsByName.get(c.documentFileName)!, { limit: K }),
    };
    if (isRerankerEnabled()) {
      retrievers["hybrid + rerank"] = async (c) => {
        const candidates = await hybridSearchChunks(c.question, await embed(c.question), idsByName.get(c.documentFileName)!, {
          limit: 12,
        });
        return rerankChunks(c.question, candidates, K);
      };
    }

    const results: Record<string, RetrieverScore> = {};
    for (const [name, retrieve] of Object.entries(retrievers)) {
      results[name] = await scoreRetriever(cases, retrieve, K);
    }

    console.log(`\nRetrieval evaluation: ${cases.length} questions, top ${K}\n`);
    console.table(
      Object.fromEntries(
        Object.entries(results).map(([name, r]) => [
          name,
          { [`Recall@${K}`]: r.recallAtK.toFixed(3), MRR: r.mrr.toFixed(3) },
        ])
      )
    );
    const misses = (results["hybrid (RRF)"] ?? Object.values(results)[0]).perCase.filter((c) => c.rank === null);
    if (misses.length > 0) console.log(`Questions with no correct passage in the top ${K} (hybrid):`, misses.map((m) => m.id).join(", "));

    writeFileSync("eval/results.json", JSON.stringify({ k: K, questions: cases.length, results }, null, 2));
    console.log("\nSaved eval/results.json\n");
  });
});
