"use client";
import { python } from "@codemirror/lang-python";
import { PostgreSQL, sql, StandardSQL, MSSQL, type SQLDialect } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import CodeMirror from "@uiw/react-codemirror";
import { useMemo } from "react";
import type { Dialect } from "@/lib/types";

const DIALECT_MAP: Partial<Record<Dialect, SQLDialect>> = { postgres: PostgreSQL, tsql: MSSQL };

const theme = EditorView.theme({
  "&": { backgroundColor: "transparent" },
  ".cm-content": { caretColor: "#22d3ee" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "rgba(34,211,238,.18) !important" },
});

export default function CodeEditor({
  value,
  onChange,
  language = "sql",
  dialect,
  readOnly,
  schema,
  className,
  minHeight,
  onRun,
}: {
  value: string;
  onChange?: (v: string) => void;
  language?: "sql" | "python" | "yaml" | "text";
  dialect?: Dialect;
  readOnly?: boolean;
  schema?: Record<string, string[]>;
  className?: string;
  minHeight?: string;
  onRun?: () => void;
}) {
  const extensions = useMemo(() => {
    const ext = [theme, EditorView.lineWrapping];
    if (language === "sql") ext.push(sql({ dialect: (dialect && DIALECT_MAP[dialect]) || StandardSQL, schema, upperCaseKeywords: true }));
    if (language === "python") ext.push(python());
    if (language === "yaml") ext.push(yaml());
    if (onRun)
      ext.push(
        EditorView.domEventHandlers({
          keydown: (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              onRun();
              return true;
            }
            return false;
          },
        }),
      );
    return ext;
  }, [language, dialect, schema, onRun]);

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      theme={oneDark}
      extensions={extensions}
      readOnly={readOnly}
      editable={!readOnly}
      basicSetup={{ foldGutter: false, highlightActiveLineGutter: !readOnly, highlightActiveLine: !readOnly, autocompletion: !readOnly }}
      className={className}
      minHeight={minHeight}
      height="100%"
      style={{ height: "100%" }}
    />
  );
}
