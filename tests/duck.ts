import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { freezeNow } from "@/lib/dialect";

/** The same DuckDB build the app ships, run in Node for tests. */
export async function openDuck() {
  const require = createRequire(import.meta.url);
  const dist = dirname(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-eh.wasm"));
  const duck = require(join(dist, "duckdb-node-blocking.cjs"));
  const db = await duck.createDuckDB({ mvp: { mainModule: join(dist, "duckdb-mvp.wasm"), mainWorker: "" }, eh: { mainModule: join(dist, "duckdb-eh.wasm"), mainWorker: "" } }, new duck.VoidLogger(), duck.NODE_RUNTIME);
  await db.instantiate(() => {});
  db.open({ query: { castBigIntToDouble: true, castDecimalToDouble: true } });
  const conn = db.connect();
  const run = async (sql: string) => {
    const t = conn.query(freezeNow(sql));
    const columns: string[] = t.schema.fields.map((f: { name: string }) => f.name);
    const rows: Record<string, unknown>[] = t.toArray().map((r: Record<string, unknown>) => Object.fromEntries(columns.map((c) => [c, typeof r[c] === "bigint" ? Number(r[c]) : r[c]])));
    return { columns, rows };
  };
  return run;
}
