export type Dialect = "snowflake" | "bigquery" | "postgres" | "databricks" | "tsql";

export const DIALECTS: { id: Dialect; label: string; short: string }[] = [
  { id: "snowflake", label: "Snowflake", short: "SF" },
  { id: "bigquery", label: "BigQuery", short: "BQ" },
  { id: "postgres", label: "PostgreSQL", short: "PG" },
  { id: "databricks", label: "Databricks SQL", short: "DBX" },
  { id: "tsql", label: "T-SQL", short: "MS" },
];

export type TypeCategory = "number" | "string" | "date" | "timestamp" | "boolean" | "json";

export interface ForeignKeyRef {
  table: string;
  column: string;
  inferred?: boolean;
}

export interface Column {
  name: string;
  type: string; // as written in the DDL / inferred
  category: TypeCategory;
  pk?: boolean;
  fk?: ForeignKeyRef;
  nullable?: boolean;
  comment?: string;
  /** text that holds a date, in this strftime format. Lets made-up rows look like the real thing. */
  dateText?: string;
}

export type TableSource = "ddl" | "sample" | "file";

export interface Table {
  name: string;
  schema?: string;
  columns: Column[];
  sampleRows: Record<string, unknown>[];
  source: TableSource;
  rowCount?: number;
  /** For file-backed tables: the IndexedDB key and format */
  fileKey?: string;
  fileFormat?: "csv" | "json" | "parquet";
  /** column types the file states itself, which the CSV reader must not guess again */
  fileTypes?: Record<string, string>;
  /** where the rows came from, when not a plain file */
  origin?: "excel" | "edi";
  description?: string;
}

export type SnippetKind = "sql" | "dbt" | "pyspark" | "ddl" | "python";

export interface CodeFile {
  name: string;
  language: "sql" | "yaml" | "python" | "text";
  content: string;
}

export interface Snippet {
  id: string;
  title: string;
  kind: SnippetKind;
  dialect: Dialect;
  prompt?: string;
  files: CodeFile[];
  createdAt: number;
  /** tables read by this snippet, used for the lineage view */
  sources: string[];
}

export interface QueryHistoryItem {
  id: string;
  sql: string;
  at: number;
  ok: boolean;
  rows?: number;
  ms?: number;
}

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  ms: number;
  translated?: string;
}
