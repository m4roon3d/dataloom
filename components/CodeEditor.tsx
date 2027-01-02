"use client";
import { python } from "@codemirror/lang-python";
import { PostgreSQL, sql, StandardSQL, MSSQL, type SQLDialect } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { EditorView } from "@codemirror/view";
import CodeMirror from "@uiw/react-codemirror";
import { useMemo } from "react";
import type { Dialect } from "@/lib/types";
import { useResolvedTheme } from "./theme";
import { isLightTheme } from "@/lib/themes";

const DIALECT_MAP: Partial<Record<Dialect, SQLDialect>> = { postgres: PostgreSQL, tsql: MSSQL };

const theme = EditorView.theme({
  "&": { backgroundColor: "transparent" },
  ".cm-content": { caretColor: "var(--color-thread-400)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--color-thread-400) 22%, transparent) !important" },
});

/** Code takes its colours from the theme, like everything else. */
const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.keyword, t.operatorKeyword, t.modifier, t.definitionKeyword, t.controlKeyword], color: "var(--syn-keyword)" },
    { tag: [t.typeName, t.standard(t.name), t.className, t.bool, t.null, t.atom], color: "var(--syn-type)" },
    { tag: [t.string, t.special(t.string)], color: "var(--syn-string)" },
    { tag: [t.number, t.literal], color: "var(--syn-number)" },
    { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--syn-comment)" },
    { tag: [t.function(t.variableName), t.propertyName, t.attributeName], color: "var(--syn-func)" },
    { tag: [t.operator, t.punctuation, t.bracket], color: "var(--color-silk-500)" },
  ]),
);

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
  const light = isLightTheme(useResolvedTheme());
  const extensions = useMemo(() => {
    const ext = [theme, highlight, EditorView.lineWrapping, EditorView.darkTheme.of(!light)];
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
  }, [language, dialect, schema, onRun, light]);

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      theme="none"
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
