# Retrieval evaluation

Measures whether hybrid search (semantic + keyword, merged with Reciprocal Rank
Fusion) finds the right passages more often than vector-only search **on your own
documents**, instead of taking it on faith.

## How to run

1. Upload the documents you want to test and wait until they are **READY**.
2. Copy `eval/cases.example.json` to `eval/cases.json` and write 15–30 questions,
   a mix of:
   - questions about **exact things** (an amount, a clause number, a name, an ID),
     where keyword search should help, and
   - questions about **meaning** in different words than the document uses, where
     semantic search should help.
3. For each question, set `mustContain` to a few strings that the correct passage
   contains (all must appear in the same passage; case and line breaks are ignored)
   and `documentFileName` to the exact uploaded file name.
4. Run:
   ```powershell
   npm run eval:rag
   ```
   To also measure the cross-encoder reranker (downloads a ~25 MB model once):
   ```powershell
   $env:RERANKER="local"; npm run eval:rag
   ```

You get a table of **Recall@K** (share of questions with a correct passage in the
top K) and **MRR** (how high the first correct passage ranks) for each retriever,
and `eval/results.json`.

## Using the numbers

Only quote what the table shows, with its sample size, for example
"Recall@6 of X → Y on a 24-question set". A handful of questions is noisy, so
write enough of them, and include some that vector search already gets right.
If hybrid does not beat vector-only on your data, that is a fine result to
report honestly too.
