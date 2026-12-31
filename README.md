# Smart Document Assistant

A full-stack SaaS-style app where you upload documents (PDF, DOCX, TXT, PNG/JPG) and chat with them. It uses Retrieval-Augmented Generation (RAG) to give streamed answers with cited sources, with multi-document chat, global search and full authentication.

## Features

### Chat with your documents
- The assistant greets you with the document's name, length and predicted type, and tailors its starter questions
- Streamed answers with a Stop button, clickable source passages (with page numbers for PDFs) and suggested follow-ups
- Handles small talk and follow-ups such as "explain the second point", and summarizes whole documents from a sample of every part
- Says what a document does and doesn't cover instead of guessing
- Multi-document chat, with an experimental agent mode for comparisons

### Retrieval and answer quality
- **Hybrid search:** pgvector semantic search and PostgreSQL full-text search, merged with Reciprocal Rank Fusion, with optional reranking
- **Answer verification:** warns when a citation or figure isn't backed by the retrieved passages
- **Semantic cache:** repeats of a first question about unchanged documents are answered instantly, per user
- **Evaluation harness:** measures Recall@K and MRR on your own documents

### Document processing
- Page-aware PDF extraction and OCR for images
- A document is marked Ready only after its text and embeddings are saved
- Retryable background jobs that avoid double processing
- Automatic classification into 10 document types, with a built-in classifier or an optional Python service

### App
- Sign up, sign in and password reset with Supabase Auth, protected routes and rate limiting
- Document search, filter, sort, rename and delete
- Global search, conversation history, usage dashboard and light/dark theme

## Tech stack

| Layer | Technology |
|---|---|
| App | Next.js 14 (App Router), React, TypeScript, Tailwind CSS |
| Database, auth, storage | Supabase (PostgreSQL, pgvector), Prisma |
| LLM | Groq (`openai/gpt-oss-120b`) |
| Embeddings | `all-MiniLM-L6-v2` via transformers.js, run inside the app |
| File reading | pdf-parse, mammoth, Tesseract.js |
| Optional ML service | Python, FastAPI, scikit-learn, DistilBERT |
| Testing | Vitest, Python unittest, Playwright (skeleton) |

## Architecture

```
Upload -> Supabase Storage (private bucket)
       -> extract text -> chunk -> embed -> Postgres + pgvector

Question -> small talk? / cached answer?
         -> hybrid search (meaning + exact words)
         -> Groq generates a cited answer
         -> citations and figures are verified
```

## Getting started

**Requirements:** Node.js 20+, a [Supabase](https://supabase.com) project and a [Groq](https://console.groq.com) API key.

1. Clone and install:

   ```bash
   git clone https://github.com/ruchitan09-coder/smart-doc-assistant.git
   cd smart-doc-assistant
   npm install
   cp .env.example .env
   ```

2. In Supabase, enable the `vector` extension and create a **private** storage bucket named `documents`.

3. Fill in `.env` (see below). Generate `CRON_SECRET` with:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

4. Set up the database and start the app:

   ```bash
   npx prisma migrate deploy
   npx prisma generate
   npm run dev
   ```

5. Run `supabase/rls-policies.sql` in the Supabase SQL Editor, then open http://localhost:3000.

## Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Pooled connection string (port 6543) |
| `DIRECT_URL` | Session connection string (port 5432), used for migrations |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase client |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase access (keep secret) |
| `SUPABASE_STORAGE_BUCKET` | Storage bucket name (`documents`) |
| `GROQ_API_KEY` | LLM access |
| `NEXT_PUBLIC_SITE_URL` | Public address of the app |
| `CRON_SECRET` | Protects the background worker |

Optional settings:

| Variable | Effect |
|---|---|
| `MODEL_API_URL` | Use the Python classification service |
| `HYBRID_SEARCH=false` | Use vector search only |
| `RERANKER=local` | Enable the local reranker |
| `ENABLE_AGENT=true` | Enable the comparison agent |
| `RETRIEVAL_MAX_DISTANCE` | Relevance cutoff (default 0.8) |
| `GROQ_MODEL`, `GROQ_FAST_MODEL` | Chat and helper models |
| `LLM_PRICE_INPUT_PER_M`, `LLM_PRICE_OUTPUT_PER_M` | USD per million tokens, for cost estimates |

## Document classification

A built-in TypeScript TF-IDF classifier works with no setup. To use the Python service instead:

```bash
python -m venv .venv
# Windows: .venv\Scripts\Activate.ps1    macOS/Linux: source .venv/bin/activate
npm run ml:install
npm run ml:train        # TF-IDF baseline (npm run ml:train:bert for DistilBERT)
npm run ml:serve
```

Set `MODEL_API_URL="http://127.0.0.1:8000"` and restart the app. If the service is unreachable, the built-in classifier takes over. See `ml/README.md`.

The bundled dataset is very small, so it demonstrates the pipeline rather than reliable accuracy.

## Background jobs

Every upload creates a processing job. The browser starts it immediately, and `/api/jobs/run` retries jobs that failed or stalled. The endpoint requires `Authorization: Bearer $CRON_SECRET`.

`vercel.json` runs it once a day, the most Vercel's Hobby plan allows. For faster retries, use an external scheduler.

## Testing

```bash
npx tsc --noEmit
npm run test
python -m unittest discover -s ml/tests -v   # needs numpy, pandas, scikit-learn, joblib
npm run eval:rag                             # retrieval quality; see eval/README.md
```

## Deployment (Vercel + Supabase)

1. Import the repository into [Vercel](https://vercel.com).
2. Add the environment variables, setting `NEXT_PUBLIC_SITE_URL` to your Vercel address.
3. In Supabase, open Authentication, then URL Configuration, and add your Vercel address.
4. Deploy. If you use a separate production database, run `npx prisma migrate deploy` against it.

The Python service does not run on Vercel. Host it elsewhere or use the built-in classifier.

## Security

- The Groq and Supabase service-role keys are used only on the server.
- Files are stored in a private bucket and accessed through short-lived signed URLs.
- API routes check that you own the data before returning or changing it.
- Document text is treated as untrusted input to reduce prompt-injection risk.
- Row-Level Security policies add a second layer for Supabase client access. Prisma connects with a privileged role, so route ownership checks remain the main protection.

## Limitations

- OCR is English only and does not describe pictures. Scanned PDFs are not OCR'd.
- Vercel rejects request bodies over 4.5 MB, so larger uploads fail there.
- Summaries of long documents use a sample of passages.
- The job queue is a database table, suited to low volume.
- Database-backed features have no automated tests, and the end-to-end test is skipped.
