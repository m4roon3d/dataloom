import { knownValues, mainDate } from "./ai/ir";
import type { Column, Table } from "./types";

export interface Challenge {
  id: string;
  title: string;
  difficulty: "easy" | "medium" | "hard";
  prompt: string;
  hint: string;
  expected: string; // DuckDB SQL
  checkOrder: boolean;
  xp: number;
  tables: string[];
}

const q = (s: string) => (/^[a-z_][a-z0-9_]*$/.test(s) && !/^(order|group|user|date|year|month|plan|role|status|value)$/.test(s) ? s : `"${s}"`);
const labelCol = (t: Table) => t.columns.find((c) => c.category === "string" && /name|title/.test(c.name)) ?? t.columns.find((c) => c.category === "string" && !c.pk && !c.fk && /email|code/.test(c.name));
const moneyCol = (t: Table) => t.columns.find((c) => c.category === "number" && !c.pk && !c.fk && /amount|revenue|total|mrr|balance|price|value/.test(c.name));
const pkOf = (t: Table) => t.columns.find((c) => c.pk);
const catCol = (t: Table) =>
  t.columns.find((c) => c.category === "string" && !c.pk && !c.fk && !/name|email|id$|session|title/.test(c.name) && knownValues(t, c).length >= 2 && knownValues(t, c).length <= 12);

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}

export function buildChallenges(tables: Table[]): Challenge[] {
  const out: Challenge[] = [];
  const add = (c: Omit<Challenge, "id" | "xp">) => out.push({ ...c, id: hash(c.expected), xp: c.difficulty === "easy" ? 10 : c.difficulty === "medium" ? 25 : 50 });
  const byName = new Map(tables.map((t) => [t.name, t]));
  const facts = tables.filter((t) => t.columns.some((c) => c.fk && byName.has(c.fk.table))).sort((a, b) => (b.rowCount ?? 0) - (a.rowCount ?? 0));
  const main = facts[0] ?? [...tables].sort((a, b) => (b.rowCount ?? 0) - (a.rowCount ?? 0))[0];
  if (!main) return out;

  add({ title: `Count the ${main.name} rows`, difficulty: "easy", prompt: `How many rows are in **${main.name}**? Return one column.`, hint: "COUNT(*) counts every row, including ones with NULLs.", expected: `SELECT COUNT(*) AS row_count FROM ${q(main.name)}`, checkOrder: false, tables: [main.name] });

  const cat = catCol(main);
  if (cat) {
    add({ title: `Rows per ${cat.name}`, difficulty: "easy", prompt: `For each **${cat.name}** in ${main.name}, return the ${cat.name} and the number of rows. Most frequent first.`, hint: `GROUP BY ${cat.name}, then ORDER BY the count descending.`, expected: `SELECT ${q(cat.name)}, COUNT(*) AS n FROM ${q(main.name)} GROUP BY 1 ORDER BY 2 DESC, 1`, checkOrder: false, tables: [main.name] });
  }

  const date = mainDate(main);
  if (date) {
    add({ title: `Monthly ${main.name} volume`, difficulty: "medium", prompt: `Return each month (as the first day of the month, a DATE) and the number of **${main.name}** rows in it, for rows where **${date.name}** falls in 2026. Two columns.`, hint: "DATE_TRUNC('month', col) gives the first day of the month. Cast it to DATE if your column is a timestamp.", expected: `SELECT CAST(DATE_TRUNC('month', ${q(date.name)}) AS DATE) AS month, COUNT(*) AS n FROM ${q(main.name)} WHERE ${q(date.name)} >= '2026-01-01' AND ${q(date.name)} < '2027-01-01' GROUP BY 1 ORDER BY 1`, checkOrder: false, tables: [main.name] });
  }

  // join with the most interesting parent
  const fk = main.columns.find((c) => c.fk && byName.get(c.fk.table) && labelCol(byName.get(c.fk.table)!));
  const parent = fk ? byName.get(fk.fk!.table)! : undefined;
  const money = moneyCol(main);
  if (fk && parent) {
    const label = labelCol(parent)!;
    const pk = pkOf(parent) ?? parent.columns[0];
    if (money) {
      add({ title: `Top 5 ${parent.name} by ${money.name}`, difficulty: "medium", prompt: `Join **${main.name}** to **${parent.name}** and return the 5 ${parent.name} rows with the highest total **${money.name}**: their ${label.name} and the total (rounded to 2 decimals). Highest first; break ties by ${label.name}.`, hint: `JOIN on ${main.name}.${fk.name} = ${parent.name}.${pk.name}, GROUP BY the ${label.name}, ORDER BY the SUM descending, LIMIT 5. Group by the key too if names can repeat.`, expected: `SELECT p.${q(label.name)}, ROUND(SUM(f.${q(money.name)}), 2) AS total FROM ${q(main.name)} f JOIN ${q(parent.name)} p ON f.${q(fk.name)} = p.${q(pk.name)} GROUP BY p.${q(pk.name)}, p.${q(label.name)} ORDER BY total DESC, p.${q(label.name)} LIMIT 5`, checkOrder: true, tables: [main.name, parent.name] });
    }
    add({ title: `${parent.name} with and without ${main.name}`, difficulty: "medium", prompt: `Return two numbers: how many ${parent.name} rows **have** at least one matching row in ${main.name}, and how many **have none**. Columns: with_rows, without_rows.`, hint: "LEFT JOIN (or EXISTS) from the parent, then count with a CASE or FILTER. Avoid NOT IN when the child column can be NULL.", expected: `SELECT COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM ${q(main.name)} f WHERE f.${q(fk.name)} = p.${q(pk.name)})) AS with_rows, COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM ${q(main.name)} f WHERE f.${q(fk.name)} = p.${q(pk.name)})) AS without_rows FROM ${q(parent.name)} p`, checkOrder: false, tables: [main.name, parent.name] });
    if (date) {
      const mpk = pkOf(main) ?? main.columns[0];
      add({ title: `Latest ${main.name} per ${parent.name}`, difficulty: "hard", prompt: `For each ${parent.name} that has rows in ${main.name}, return its **${fk.name}** and the **${mpk.name}** of its most recent row by ${date.name}. If two rows share the latest ${date.name}, take the higher ${mpk.name}.`, hint: `ROW_NUMBER() OVER (PARTITION BY ${fk.name} ORDER BY ${date.name} DESC, ${mpk.name} DESC) and keep row 1. QUALIFY works in DuckDB, Snowflake, BigQuery and Databricks.`, expected: `SELECT ${q(fk.name)}, ${q(mpk.name)} FROM ${q(main.name)} QUALIFY ROW_NUMBER() OVER (PARTITION BY ${q(fk.name)} ORDER BY ${q(date.name)} DESC, ${q(mpk.name)} DESC) = 1`, checkOrder: false, tables: [main.name] });
    }
  }
  if (date && money) {
    add({ title: `Running total of ${money.name}`, difficulty: "hard", prompt: `Return each month (first day, as DATE), the total **${money.name}** in that month (rounded to 2 decimals) and a running total across months (rounded to 2 decimals). Three columns, oldest month first.`, hint: "Aggregate by month in a CTE, then SUM(total) OVER (ORDER BY month).", expected: `WITH m AS (SELECT CAST(DATE_TRUNC('month', ${q(date.name)}) AS DATE) AS month, SUM(${q(money.name)}) AS total FROM ${q(main.name)} GROUP BY 1) SELECT month, ROUND(total, 2) AS total, ROUND(SUM(total) OVER (ORDER BY month), 2) AS running_total FROM m ORDER BY month`, checkOrder: true, tables: [main.name] });
    add({ title: `Month-over-month change`, difficulty: "hard", prompt: `For each month, return the month (first day, as DATE), total **${money.name}** (rounded to 2), and the % change from the previous month rounded to 1 decimal (NULL for the first month). Oldest first.`, hint: "LAG(total) OVER (ORDER BY month). Guard the division with NULLIF(prev, 0).", expected: `WITH m AS (SELECT CAST(DATE_TRUNC('month', ${q(date.name)}) AS DATE) AS month, SUM(${q(money.name)}) AS total FROM ${q(main.name)} GROUP BY 1) SELECT month, ROUND(total, 2) AS total, ROUND(100.0 * (total - LAG(total) OVER (ORDER BY month)) / NULLIF(LAG(total) OVER (ORDER BY month), 0), 1) AS pct_change FROM m ORDER BY month`, checkOrder: true, tables: [main.name] });
  }
  // top N per group through a two-level join
  if (fk && parent && money) {
    const grp = catCol(parent) ?? parent.columns.find((c) => c.category === "string" && !c.pk && /country|category|segment|region|type|industry/.test(c.name));
    const label = labelCol(parent);
    const pk = pkOf(parent);
    if (grp && label && pk) {
      add({ title: `Top 2 ${parent.name} per ${grp.name}`, difficulty: "hard", prompt: `For each **${grp.name}** of ${parent.name}, find the 2 ${parent.name} rows with the highest total ${main.name}.${money.name}. Return ${grp.name}, ${pk.name} and the total (rounded to 2). Ties: lower ${pk.name} wins. Skip NULL ${grp.name}.`, hint: "Aggregate per parent, then ROW_NUMBER() OVER (PARTITION BY group ORDER BY total DESC, key) <= 2.", expected: `WITH t AS (SELECT p.${q(grp.name)}, p.${q(pk.name)}, SUM(f.${q(money.name)}) AS total FROM ${q(main.name)} f JOIN ${q(parent.name)} p ON f.${q(fk.name)} = p.${q(pk.name)} WHERE p.${q(grp.name)} IS NOT NULL GROUP BY 1, 2) SELECT ${q(grp.name)}, ${q(pk.name)}, ROUND(total, 2) AS total FROM t QUALIFY ROW_NUMBER() OVER (PARTITION BY ${q(grp.name)} ORDER BY total DESC, ${q(pk.name)}) <= 2`, checkOrder: false, tables: [main.name, parent.name] });
    }
  }
  // file tables: data quality challenges
  for (const t of tables.filter((x) => x.source === "file").slice(0, 2)) {
    const key = t.columns.find((c) => /(^id$|_id$)/.test(c.name)) ?? t.columns[0];
    add({ title: `Duplicate keys in ${t.name}`, difficulty: "easy", prompt: `Your uploaded file **${t.name}** may contain repeated **${key.name}** values. Return each ${key.name} that appears more than once and how many times. Two columns.`, hint: "GROUP BY the key and keep groups with HAVING COUNT(*) > 1.", expected: `SELECT ${q(key.name)}, COUNT(*) AS n FROM ${q(t.name)} GROUP BY 1 HAVING COUNT(*) > 1`, checkOrder: false, tables: [t.name] });
    const nullable = t.columns.find((c) => c !== key && c.nullable);
    if (nullable) add({ title: `Missing ${nullable.name}`, difficulty: "easy", prompt: `How many rows of **${t.name}** have no **${nullable.name}**? One column.`, hint: "COUNT(*) with WHERE col IS NULL, or COUNT(*) - COUNT(col).", expected: `SELECT COUNT(*) AS n FROM ${q(t.name)} WHERE ${q(nullable.name)} IS NULL`, checkOrder: false, tables: [t.name] });
  }
  void ({} as Column);
  return out;
}

function norm(v: unknown): string {
  if (v === null || v === undefined) return "∅";
  if (typeof v === "number") return (Math.round(v * 100) / 100).toFixed(2);
  if (typeof v === "boolean") return v ? "true" : "false";
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}( 00:00:00)?$/.test(s)) return s.slice(0, 10);
  if (/^-?\d+(\.\d+)?$/.test(s)) return (Math.round(Number(s) * 100) / 100).toFixed(2);
  return s;
}

export interface GradeResult {
  pass: boolean;
  message: string;
  diffRow?: { yours: string[]; expected: string[] };
}

export function grade(user: { columns: string[]; rows: Record<string, unknown>[] }, exp: { columns: string[]; rows: Record<string, unknown>[] }, checkOrder: boolean): GradeResult {
  if (user.columns.length !== exp.columns.length) return { pass: false, message: `Your query returns ${user.columns.length} column${user.columns.length === 1 ? "" : "s"}; the answer has ${exp.columns.length} (${exp.columns.join(", ")}).` };
  if (user.rows.length !== exp.rows.length) return { pass: false, message: `Your query returns ${user.rows.length} row${user.rows.length === 1 ? "" : "s"}; the answer has ${exp.rows.length}.` };
  const toArr = (r: { columns: string[]; rows: Record<string, unknown>[] }) => r.rows.map((row) => r.columns.map((c) => norm(row[c])));
  let a = toArr(user);
  let b = toArr(exp);
  if (!checkOrder) {
    const key = (x: string[]) => JSON.stringify(x);
    a = [...a].sort((x, y) => key(x).localeCompare(key(y)));
    b = [...b].sort((x, y) => key(x).localeCompare(key(y)));
  }
  for (let i = 0; i < a.length; i++) {
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) {
      return { pass: false, message: checkOrder ? `Row ${i + 1} differs (order matters for this one).` : "The values don't match the answer.", diffRow: { yours: a[i], expected: b[i] } };
    }
  }
  return { pass: true, message: `Correct: all ${exp.rows.length} row${exp.rows.length === 1 ? "" : "s"} match.` };
}

// ---------------- System design flash scenarios ----------------

export interface Flash {
  id: string;
  topic: string;
  level: "core" | "senior";
  q: string;
  options: string[];
  answer: number;
  why: string;
}

export const FLASH: Flash[] = [
  { id: "part-1", topic: "Partitioning", level: "core", q: "A 4 TB events table in BigQuery is queried mostly for the last 7 days and filtered by customer_id. What layout cuts cost the most?", options: ["Partition by customer_id, cluster by event_date", "Partition by DATE(event_ts), cluster by customer_id", "Shard into one table per day (events_YYYYMMDD)", "No partitioning; rely on SELECT column pruning"], answer: 1, why: "Date partitioning prunes everything outside the 7-day window, and clustering on customer_id sorts blocks so the customer filter skips most of what remains. Date-sharded tables are a legacy pattern with metadata overhead, and integer-range partitioning on a high-cardinality id hits the 10,000 partition limit." },
  { id: "part-2", topic: "Partitioning", level: "senior", q: "Your Spark job writes a Delta table partitioned by user_id (2M users). Reads are slow and the job creates millions of tiny files. Best fix?", options: ["Increase spark.sql.shuffle.partitions", "Partition by a low-cardinality column like event_date and use liquid clustering or Z-ORDER on user_id", "Switch the table format to CSV", "Partition by user_id and hour"], answer: 1, why: "Partition columns should have low cardinality (aim for partitions of ~1 GB). High-cardinality partitioning creates the small-files problem. Keep the date as the partition and use clustering (liquid clustering / Z-ORDER) for user_id to get data skipping without tiny files." },
  { id: "scd-1", topic: "SCD", level: "core", q: "Finance needs to report revenue by the customer's segment at the time of each order, even after customers change segment. Which dimension design?", options: ["SCD Type 1: overwrite the segment", "SCD Type 2: new row per change with valid_from / valid_to and a surrogate key", "SCD Type 3: add a previous_segment column", "Store segment only in the fact table as free text"], answer: 1, why: "Type 2 keeps full history: each version gets its own surrogate key, and facts point at the version that was current when they happened. Type 1 loses history and Type 3 keeps only one prior value." },
  { id: "scd-2", topic: "SCD", level: "senior", q: "In an SCD2 MERGE, a source row arrives with a changed attribute. What must the load do?", options: ["UPDATE the current row in place", "Close the current row (set valid_to, is_current = false) and INSERT a new current row", "DELETE the old row and insert the new one", "Insert the new row and leave the old row marked current"], answer: 1, why: "SCD2 expires the active version and inserts a new one. A common trick is a MERGE whose source unions the changed rows twice: once to match and close the old version, once with a NULL merge key so it inserts the new version." },
  { id: "stream-1", topic: "Streaming", level: "core", q: "Fraud scoring must react to card transactions within 2 seconds. The nightly reporting load is fine as is. What ingestion pattern for fraud?", options: ["Hourly batch from the OLTP database", "Kafka (or Kinesis/Pub/Sub) with a stream processor like Flink or Spark Structured Streaming", "Daily file drops to S3", "Snowpipe with a 1-hour schedule"], answer: 1, why: "Sub-second to seconds latency needs an event log plus a stream processor. Keep batch for reporting; mixing both (each where it fits) is normal. Pushing everything to streaming adds cost and operational load without value for daily reports." },
  { id: "stream-2", topic: "Streaming", level: "senior", q: "A streaming aggregation by event time keeps growing its state store and memory. What is missing?", options: ["A larger cluster", "A watermark so late data older than a threshold is dropped and old state can be evicted", "Exactly-once sinks", "More Kafka partitions"], answer: 1, why: "Without a watermark the engine must keep every window open forever in case late events arrive. A watermark (e.g. 10 minutes) bounds lateness, so finished windows are emitted and their state is cleared." },
  { id: "stream-3", topic: "Streaming", level: "senior", q: "Your consumer may process the same Kafka message twice after a restart. How do you keep the warehouse correct?", options: ["Hope it doesn't happen", "Make the sink idempotent: upsert/MERGE on a natural or event id, or dedupe on event_id", "Disable consumer retries", "Use auto-commit with a smaller interval"], answer: 1, why: "At-least-once delivery is the norm. Idempotent writes keyed on a unique event id (MERGE, or dedupe in a staging step) give effectively-once results even when messages repeat." },
  { id: "sf-1", topic: "Snowflake", level: "core", q: "A 3 TB Snowflake fact table is almost always filtered by order_date, but Query Profile shows most micro-partitions are scanned. What helps most?", options: ["Add an index on order_date", "Define a clustering key on order_date (or load in date order)", "Upsize the warehouse to 4XL", "Turn off result caching"], answer: 1, why: "Snowflake has no indexes; it prunes micro-partitions using min/max metadata. Clustering on the filter column makes those ranges tight so pruning works. A bigger warehouse just scans the same data faster and costs more." },
  { id: "sf-2", topic: "Snowflake", level: "core", q: "Dashboards slow down every morning at 9 when 200 analysts log in, but each query is small. Best Snowflake setting?", options: ["Scale up to a 6XL warehouse", "Multi-cluster warehouse (scale out) with auto-scale", "Increase AUTO_SUSPEND to 24 hours", "Create one warehouse per table"], answer: 1, why: "Concurrency problems are solved by scaling out (more clusters), not up. A multi-cluster warehouse adds clusters while queries queue and removes them when demand drops." },
  { id: "cdc-1", topic: "CDC", level: "core", q: "You need to replicate a Postgres OLTP table to the lakehouse, including deletes, with minimal load on the source. Best approach?", options: ["Full table export every hour", "Log-based CDC (e.g. Debezium reading the WAL) into Kafka, then MERGE", "Query rows WHERE updated_at > last run", "Database triggers writing to a CSV"], answer: 1, why: "Log-based CDC reads the write-ahead log, captures inserts, updates and deletes, and barely touches the source. An updated_at watermark misses hard deletes and rows updated without the column changing." },
  { id: "late-1", topic: "Modelling", level: "senior", q: "Facts sometimes arrive before their customer dimension row exists. How do you avoid losing them?", options: ["Drop facts that fail the join", "Insert an 'inferred member' placeholder dimension row, then update it when the real row arrives", "Hold all facts until the next day", "Join facts to dimensions only at query time"], answer: 1, why: "Late-arriving (early-arriving fact) dimensions are handled with an inferred member: a placeholder row with the natural key and unknown attributes. Facts load with a valid surrogate key and the dimension is filled in later." },
  { id: "model-1", topic: "Modelling", level: "core", q: "Why do star schemas use surrogate keys for dimensions instead of source system ids?", options: ["They are shorter to type", "They decouple from source systems, support SCD2 versions and let you combine sources with clashing ids", "Warehouses can't join on strings", "They are required by SQL"], answer: 1, why: "Surrogate keys isolate the model from source changes, allow several versions of one entity (SCD2), and avoid collisions when merging sources." },
  { id: "model-2", topic: "Modelling", level: "core", q: "What does the grain of a fact table mean?", options: ["The file format it is stored in", "Exactly what one row represents, e.g. one order line per product per order", "How often it is refreshed", "The number of columns"], answer: 1, why: "Declaring the grain first prevents double counting and mixed-level facts. Every measure and dimension must be true at that grain." },
  { id: "fmt-1", topic: "Storage", level: "core", q: "Analysts read 6 of 120 columns from a large table. Which file format suits it?", options: ["CSV", "JSON lines", "Parquet (columnar)", "Avro (row-based)"], answer: 2, why: "Columnar formats such as Parquet and ORC read only the needed columns and compress well. Avro is row-based and better for write-heavy streaming and schema-evolving messages." },
  { id: "fmt-2", topic: "Storage", level: "senior", q: "What do table formats like Delta Lake and Apache Iceberg add on top of Parquet files?", options: ["Faster CSV parsing", "ACID transactions, schema evolution, time travel and file-level statistics via a metadata/transaction log", "Automatic dashboards", "Row-level indexes like B-trees"], answer: 1, why: "A transaction log (Delta) or manifest tree (Iceberg) makes many Parquet files behave like a table: atomic commits, concurrent writers, MERGE/DELETE, time travel and data skipping." },
  { id: "spark-1", topic: "Spark", level: "core", q: "Joining a 2 TB fact with a 30 MB country lookup is slow and shuffles heavily. Fix?", options: ["Repartition the fact by country", "Broadcast the small table (broadcast hash join)", "Collect the fact to the driver", "Use a cross join"], answer: 1, why: "Broadcasting ships the small table to every executor, so the large table is joined in place without a shuffle." },
  { id: "spark-2", topic: "Spark", level: "senior", q: "One Spark task runs for 40 minutes while 199 others finish in 2. The join key has a few very hot values. Best remedy?", options: ["Add more executors", "Handle skew: enable AQE skew join, or salt the hot keys", "Cache the DataFrame", "Lower the executor memory"], answer: 1, why: "That is data skew. Adaptive Query Execution can split skewed partitions automatically; salting (adding a random suffix to hot keys and replicating the other side) spreads the work manually." },
  { id: "dbt-1", topic: "dbt", level: "core", q: "A dbt model over 2 billion events takes 3 hours as a full rebuild every night. New events only append. Best materialization?", options: ["view", "table", "incremental with an is_incremental() filter on the event timestamp", "ephemeral"], answer: 2, why: "Incremental models process only new rows on each run. With a unique_key and merge strategy they can also handle late updates; run --full-refresh when the logic changes." },
  { id: "dbt-2", topic: "dbt", level: "core", q: "Where should a 'customer_id is unique and not null' rule live in a dbt project?", options: ["In a comment", "As generic tests (unique, not_null) in the model's schema.yml", "In the BI tool", "Nowhere; trust the source"], answer: 1, why: "Generic tests run with dbt build and fail the pipeline before bad data reaches consumers. Add relationships and accepted_values tests for foreign keys and enums too." },
  { id: "orch-1", topic: "Orchestration", level: "senior", q: "You need to backfill 2 years of daily partitions after fixing a bug. What property must each daily task have?", options: ["It must use CURRENT_DATE", "It must be idempotent and parameterized by its logical date, overwriting only its own partition", "It must append without deleting", "It must run in a single huge task"], answer: 1, why: "Tasks that depend on the run's logical date (not wall-clock time) and replace their own partition can be rerun or backfilled any number of times with the same result." },
  { id: "arch-1", topic: "Architecture", level: "senior", q: "Kappa architecture differs from Lambda architecture because it…", options: ["Uses only batch processing", "Uses one streaming pipeline for both real-time and reprocessing (by replaying the log) instead of separate batch and speed layers", "Removes the need for storage", "Requires a data warehouse"], answer: 1, why: "Lambda keeps a batch layer and a speed layer with duplicate logic. Kappa keeps a single streaming codebase and reprocesses history by replaying the retained event log." },
  { id: "arch-2", topic: "Architecture", level: "core", q: "When does an ELT approach (load raw, transform in the warehouse) beat classic ETL?", options: ["When the warehouse is too small to store raw data", "When the warehouse is scalable and you want raw history kept, SQL-based transforms and easy reprocessing", "Only for unstructured data", "Never"], answer: 1, why: "Modern cloud warehouses separate storage and compute, so loading raw data and transforming with SQL (often dbt) is cheaper to change and easy to replay. ETL still fits when data must be masked or reduced before it lands." },
  { id: "gov-1", topic: "Governance", level: "senior", q: "A GDPR erasure request arrives for one customer whose data sits in Parquet files of a data lake. Most practical approach?", options: ["Ignore it because files are immutable", "Use a table format that supports DELETE (Delta/Iceberg/Hudi), delete the rows, then vacuum old files after the retention window", "Rename the customer's columns", "Delete the whole bucket"], answer: 1, why: "Plain Parquet makes row deletes painful. Table formats rewrite only the affected files on DELETE; a later VACUUM/expire-snapshots removes old versions so the data is truly gone." },
  { id: "dq-1", topic: "Data quality", level: "core", q: "Upstream silently renamed a column and your pipeline loaded NULLs for a week. What prevents this?", options: ["More dashboards", "Data contracts plus schema checks and null/volume tests that fail the pipeline", "Bigger clusters", "Manual spot checks every quarter"], answer: 1, why: "A data contract fixes the schema and semantics with the producer, and automated tests (schema, not_null, row-count anomaly) stop the load as soon as the contract breaks." },
  { id: "bq-1", topic: "BigQuery", level: "core", q: "An analyst's BigQuery query scans 900 GB though they only need yesterday's rows. The table is partitioned by event_date. What is the likely mistake?", options: ["They used LIMIT 100", "The filter wraps the partition column, e.g. WHERE FORMAT_DATE('%F', event_date) = '…', or filters on a different column", "They selected only 3 columns", "They used a CTE"], answer: 1, why: "Partition pruning needs a filter BigQuery can evaluate against the partition column directly (WHERE event_date = DATE '…'). LIMIT does not reduce bytes scanned. Setting require_partition_filter on the table prevents the mistake." },
  { id: "idx-1", topic: "Databases", level: "core", q: "A Postgres query joins orders to customers on customer_id and is slow. EXPLAIN shows a sequential scan of 50M orders for one customer. First fix?", options: ["Add an index on orders(customer_id)", "VACUUM FULL every hour", "Switch to SERIALIZABLE isolation", "Increase work_mem to 64 GB"], answer: 0, why: "Postgres does not index foreign keys automatically. A B-tree index on the FK column turns the scan into an index lookup." },
];
