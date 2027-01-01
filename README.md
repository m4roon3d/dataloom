# dataloom

A local-first workbench for data engineers and analysts. Everything runs in the browser: schemas, queries and uploaded files never leave your machine unless you turn on a live AI endpoint.

## What is in it

| Page | What it does |
| --- | --- |
| **Home** | The open workspace at a glance, drawn as cloth: every table is a band, every foreign key and mapping is a thread. Drop a file anywhere in the app and dataloom works out what it is. |
| **Schema** | Paste `CREATE TABLE` statements or open one of four samples. The diagram shows types, keys and relationships (declared, or inferred from `*_id` names). Export DDL for any warehouse, write a data dictionary, and compare two versions of a schema with each change rated safe, check or breaking. **Load its rows from a file** puts real data into a table that was only described. |
| **Mappings** | Source to target, with a rule per column, lookups along foreign keys, extra joins and a row filter. Checks run as you edit. Pick how rows are loaded: **append**, **full refresh**, **merge** (with an optional newer-than-last-load filter) or **keep history** (SCD type 2). **What changes** runs the load in DuckDB and shows new, updated, unchanged and closed rows before you ship it. Generates the load script for the active warehouse, a dbt model or snapshot with tests, and the mapping sheet as Excel or CSV. |
| **Pipelines** | Put mappings in order with tests and reconciliations between them. Steps that do not depend on each other run side by side. Run it in the browser, then take away an Airflow DAG (Airflow 2 and 3) or a dbt project. |
| **Lineage** | Every column from source to target across all mappings. Pick one to see what feeds it, what depends on it and the rule at each step. Exports to CSV. |
| **SQL lab** | Plain English to SQL, a dbt model, PySpark or DDL, with dialect translation, an explanation of the plan, and results as a table or chart. |
| **Profiler** | Row counts, empties, distributions and findings for a file or table, then dbt tests and a draft data contract from what it found. |
| **Reconcile** | Compare a source and a target on a key: missing, extra, repeated and changed rows, control totals, and a report to sign off. |
| **EDI reader** | X12 204, 210, 214 and 990 files as flat tables with readable columns. Checks the envelope (control numbers, segment counts, delimiters) and shows each message with its segments explained. |
| **Practice** | SQL challenges on the loaded tables, and system-design questions. |

`Ctrl/Cmd + K` opens the command palette. The warehouse selector (Snowflake, BigQuery, PostgreSQL, Databricks SQL, T-SQL) drives every page.

### Files it reads

| File | What happens |
| --- | --- |
| CSV, TSV, JSON, Parquet, Excel | Becomes a table and is profiled. Excel asks for the sheet and heading row when there is a choice. |
| Excel or CSV mapping sheet | Becomes a working mapping. Headings are matched by meaning, and plain-English rules such as "trim and upper" or "convert to date YYYYMMDD" are turned into rules. Anything it could not read is listed for review. |
| X12 EDI | Opens in the EDI reader. |
| PowerCenter XML export | Mappings are rebuilt from the source qualifier, expression, filter, sorter, lookup and update strategy. Joiners, aggregators, routers and unions are not read yet: the import lists them and leaves their columns unmapped. |
| `.sql` with `CREATE TABLE` | Becomes a schema. |
| `.dataloom` backup | Restores its workspaces next to the ones you have. |

### Workspaces, backup and offline use

Each workspace keeps its own tables, files, mappings, pipelines and saved code in the browser. A backup is one file with all of it, uploaded data included; AI keys are never part of it.

The app can be installed from the browser and works without a connection. The service worker is written after each production build by `scripts/build-sw.mjs`, which lists every file with its hash. Online, pages always come from the network, so a release shows at once.

## Architecture

- **Next.js (App Router), TypeScript, Tailwind CSS v4.** Colours are roles (`ink` surfaces, `silk` text, `thread` accent, state colours) defined once per theme in `app/globals.css`. Six themes, four dark and two light. Type is Mona Sans and Commit Mono, both bundled.
- **Stores** (`lib/store.ts`, `lib/workspaces.ts`): Zustand with one localStorage entry per workspace. File contents live in IndexedDB under a key per workspace and table.
- **DuckDB-Wasm** (`lib/duckdb.ts`) is served from `public/duckdb` (copied on `npm install`). Tables without real data get rows made up by `lib/synth.ts`, consistent across foreign keys.
- **Mappings and loads**: `lib/mapping.ts` builds the SELECT and its checks, `lib/load.ts` the load script, dbt files and dry run, `lib/pipeline.ts` the run plan and the Airflow and dbt exports, `lib/lineage.ts` the column graph.
- **Readers**: `lib/edi.ts`, `lib/xlsx.ts`, `lib/sttm.ts`, `lib/powercenter.ts`. `lib/intake.ts` decides which one a file needs.
- **Dialects** (`lib/dialect.ts`) rewrites functions, intervals, quoting and casts between the five warehouses and lists every rule it applied. Rules typed in a mapping follow when you switch warehouse.
- **Built-in query writer** (`lib/ai/ir.ts`, `lib/ai/render.ts`) plans a query from the question and the schema. No key needed.
- **Live AI**: Settings accepts any OpenAI-compatible base URL, key and model.

### The `/api/ai` route and hosting

`app/api/ai/route.server.ts` proxies chat completions to the configured endpoint (key from the request or from `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` server env vars).

- `npm run build && npm start` (or any Node host such as Render or Vercel) includes the route; tick "Send through this server's /api/ai route" in Settings.
- `npm run build:pages` produces a static export for GitHub Pages. A static site cannot run a POST route, so the file is excluded from that build (via `pageExtensions`) and the browser calls the endpoint directly. Demo mode works either way.

## Run locally

```bash
npm install
npm run dev          # http://localhost:3000
```

Tests:

```bash
npm test
```

They run the generated SQL for real: load scripts on PostgreSQL (PGlite) and DuckDB, imports against sample files. Set `SQL_OUT=<folder>` to also write out the scripts for every warehouse.

Static export (what GitHub Pages serves):

```bash
NEXT_PUBLIC_BASE_PATH=/dataloom npm run build:pages   # output in ./out
```

The included workflow `.github/workflows/pages.yml` builds and deploys on every push to `main`. In the repository settings, set Pages → Source to **GitHub Actions**.
