# DataForge OS

A local-first workbench for data engineers and analysts. Everything runs in the browser: schemas, queries and uploaded files never leave your machine unless you turn on a live AI endpoint.

## Modules

| Module | What it does |
| --- | --- |
| **Schema & Lineage Studio** (home) | Paste `CREATE TABLE` DDL or load one of three samples (E-Commerce star schema, SaaS events, FinTech ledger). An interactive React Flow ER diagram shows column types, PK/FK badges and relationships (declared or inferred from `*_id` names). Tap a table to trace upstream/downstream lineage, then send it to the SQL Lab or generate a pipeline. Lineage mode adds your saved SQL/dbt/PySpark snippets as downstream nodes. Export DDL for any dialect with keys, partitioning and clustering. |
| **Text-to-SQL Lab** | Plain-English prompt → SQL query, dbt model + `schema.yml` (sources, tests, incremental config), PySpark ETL (dedupe, transform, data-quality asserts, Delta MERGE) or warehouse DDL. The active schema and dialect are injected automatically. Split view with dialect translation, an explain-plan breakdown (logical steps, warnings, dialect tuning tips and DuckDB's physical plan) and **Run in Browser Sandbox**. |
| **CSV/JSON Profiler** | Drag and drop a file (or load the sample dirty dataset). DuckDB-Wasm computes row counts, null %, distinct counts, min/max/mean, histograms and type inference, then flags duplicate keys, exact duplicate rows, mixed types, mixed date formats, date gaps, casing/whitespace variants, negative values, outliers, placeholders and future dates. **Register as Workspace Table** adds it to the shared schema and the SQL sandbox. |
| **Skill Arena** | Live SQL challenges built from whatever tables are loaded, graded against the expected result in DuckDB-Wasm, plus 26 system-design flash scenarios (partitioning, SCD2, streaming, Snowflake, CDC, Spark, dbt, …) with XP and streaks. |

`Cmd/Ctrl + K` opens the command palette everywhere. The dialect selector (Snowflake, BigQuery, PostgreSQL, Databricks SQL, T-SQL) in the top bar drives every module.

## Architecture

- **Next.js (App Router) + TypeScript + Tailwind CSS v4**, Lucide icons, dark-first slate/zinc palette with cyan/emerald accents.
- **Shared Workspace Store** (`lib/store.ts`, Zustand + localStorage): `activeTables`, `activeDialect`, `savedSnippets`, query history and arena progress. Uploaded file contents live in IndexedDB.
- **DuckDB-Wasm** (`lib/duckdb.ts`) is served from `public/duckdb` (copied on `npm install`), so it works offline and on GitHub Pages. Sample tables get FK-consistent synthetic rows (`lib/synth.ts`).
- **Dialect translator** (`lib/dialect.ts`) rewrites date functions, intervals, `DATEDIFF`, `TOP`/`LIMIT`, quoting, `SAFE_CAST`/`TRY_CAST`, `IFF`/`IIF` and more between the five dialects, listing every rule it applied.
- **Demo/Mock AI** (`lib/ai/ir.ts`, `lib/ai/render.ts`) parses the question into a small schema-aware plan (base table, joins along foreign keys, metrics, dimensions, time grain, filters, patterns such as cohorts, running totals, MoM growth, top-N per group and anti-joins) and renders SQL, dbt, PySpark or DDL. No key needed.
- **Live AI**: Settings → Live AI accepts any OpenAI-compatible base URL, key and model (OpenAI, OpenRouter, Groq, Gemini, Ollama…).

### The `/api/ai` route and hosting

`app/api/ai/route.server.ts` proxies chat completions to the configured endpoint (key from the request or from `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` server env vars).

- `npm run build && npm start` (or any Node host such as Render or Vercel) includes the route; tick "Send through this server's /api/ai route" in Settings.
- `npm run build:pages` produces a static export for GitHub Pages. A static site cannot run a POST route, so the file is excluded from that build (via `pageExtensions`) and the browser calls the endpoint directly. Demo mode works either way.

## Run locally

```bash
npm install
npm run dev          # http://localhost:3000
```

Static export (what GitHub Pages serves):

```bash
NEXT_PUBLIC_BASE_PATH=/dataforge-os npm run build:pages   # output in ./out
```

The included workflow `.github/workflows/pages.yml` builds and deploys on every push to `main`. In the repository settings, set Pages → Source to **GitHub Actions**.
