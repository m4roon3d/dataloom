// Copies the DuckDB-Wasm engine into public/duckdb so the app works offline
// and from GitHub Pages without depending on a CDN.
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
const src = join("node_modules", "@duckdb", "duckdb-wasm", "dist");
const out = join("public", "duckdb");
if (!existsSync(src)) process.exit(0);
mkdirSync(out, { recursive: true });
for (const f of ["duckdb-eh.wasm", "duckdb-browser-eh.worker.js", "duckdb-mvp.wasm", "duckdb-browser-mvp.worker.js"]) {
  copyFileSync(join(src, f), join(out, f));
}
console.log("DuckDB-Wasm copied to public/duckdb");
