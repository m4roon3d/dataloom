# dataloom

A local-first workbench for data engineers and analysts. Everything runs in the browser: schemas, queries and uploaded files never leave your machine unless you turn on a live AI endpoint.

## Modules

| Module | What it does |
| --- | --- |
| **Schema & Lineage Studio** (home) | Paste `CREATE TABLE` DDL or load one of four samples (E-Commerce star schema, SaaS events, FinTech ledger, Logistics TMS with carriers, loads, shipments, EDI 214 status events and freight invoices). An interactive React Flow ER diagram shows column types, PK/FK badges and relationships (declared or inferred from `*_id` names). Tap a table to trace upstream/downstream lineage, then send it to the SQL Lab or generate a pipeline. Lineage mode adds your saved SQL/dbt/PySpark snippets as downstream nodes. **Export** DDL for any dialect, **Dictionary** exports a data dictionary (Markdown, CSV or printable HTML) with live column stats, and **Compare** diffs two schema versions, rates each change safe / check / breaking and writes the migration script for each dialect. |
| **Text-to-SQL Lab** | Plain-English prompt → SQL query, dbt model + `schema.yml` (sources, tests, incremental config), PySpark ETL (dedupe, transform, data-quality asserts, Delta MERGE) or warehouse DDL. The active schema and dialect are injected automatically. Split view with dialect translation, an explain-plan breakdown (logical steps, warnings, dialect tuning tips and DuckDB's physical plan) and **Run in Browser Sandbox**. Results show as a table or a bar/line **chart** (SVG download). |
| **Mapping Studio** | Source-to-target mapping. Pick a target table and the source that drives it; columns are auto-matched by name, and lookups follow foreign keys (many-to-one, two hops). Each target column gets a rule (direct, trim, upper/lower, cast, default if null, parse date with a format, constant or custom SQL) and a business-rule note. **Check & preview** runs the mapping in DuckDB and flags values that won't convert, required columns left empty, duplicate keys and foreign keys that find nothing. Generates the `INSERT … SELECT` for the active dialect, a dbt model with `schema.yml`, and the STTM sheet as CSV. The EDI 214 demo maps raw carrier status messages to `shipment_events`. |
| **Data Profiler** | Drag and drop a CSV, JSON or Parquet file (Parquet is decoded in the browser with hyparquet), or load the sample dirty dataset. DuckDB-Wasm computes row counts, null %, distinct counts, min/max/mean, histograms and type inference, then flags duplicate keys, exact duplicate rows, mixed types, mixed date formats, date gaps, casing/whitespace variants, negative values, outliers, placeholders and future dates. The **Tests** tab turns the profile into dbt column tests, singular tests from the findings and a draft data contract (datacontract.com format), marking the tests today's data would fail. **Register as Workspace Table** adds the file to the shared schema and the SQL sandbox. |
| **Reconcile** | Compare a source and a target (workspace tables or uploaded files) on a key: row counts, keys missing or extra on each side, duplicate keys, changed values per column, control totals for numeric columns, and schema differences. Options to trim text, ignore case and allow a numeric tolerance. Downloads a Markdown sign-off report and a CSV of changed values, and writes the same check as one query for the active dialect. |
| **Skill Arena** | Live SQL challenges built from whatever tables are loaded, graded against the expected result in DuckDB-Wasm, plus 26 system-design flash scenarios (partitioning, SCD2, streaming, Snowflake, CDC, Spark, dbt, …) with XP and streaks. |

`Cmd/Ctrl + K` opens the command palette everywhere. The dialect selector (Snowflake, BigQuery, PostgreSQL, Databricks SQL, T-SQL) in the top bar drives every module.

## Architecture

- **Next.js (App Router) + TypeScript + Tailwind CSS v4**, Lucide icons, dark-first slate/zinc palette with cyan/emerald accents.
- **Shared Workspace Store** (`lib/store.ts`, Zustand + localStorage): `activeTables`, `activeDialect`, `savedSnippets`, `savedMappings`, query history and arena progress. Uploaded file contents (text or Parquet bytes) live in IndexedDB.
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
NEXT_PUBLIC_BASE_PATH=/dataloom npm run build:pages   # output in ./out
```

The included workflow `.github/workflows/pages.yml` builds and deploys on every push to `main`. In the repository settings, set Pages → Source to **GitHub Actions**.
