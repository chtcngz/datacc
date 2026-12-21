import { useEffect, useMemo, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { HighlightStyle, bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { PostgreSQL, sql, type SQLNamespace } from '@codemirror/lang-sql';
import { tags as t } from '@lezer/highlight';
import type { SchemaResponse, ThemeMode } from '../types';
import { extractActiveStatement } from '../sqlStatement';

export interface CursorPosition {
  line: number;
  col: number;
  selectedChars: number;
}

interface SqlEditorProps {
  tabId: string;
  value: string;
  theme: ThemeMode;
  schema: SchemaResponse | null;
  onChange: (value: string) => void;
  onRunStatement: (sqlText: string) => void;
  onCursorChange?: (pos: CursorPosition) => void;
}

const sqlHighlightStyle = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--syntax-keyword)', fontWeight: '600' },
  { tag: [t.typeName, t.standard(t.typeName)], color: 'var(--syntax-type)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syntax-string)' },
  { tag: [t.number, t.integer, t.float, t.bool], color: 'var(--syntax-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syntax-func)' },
  { tag: [t.operator, t.punctuation], color: 'var(--syntax-operator)' },
  { tag: [t.name, t.variableName, t.propertyName], color: 'var(--syntax-ident)' },
]);

function buildEditorTheme(mode: ThemeMode) {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: 'var(--bg-editor)',
        color: 'var(--text-primary)',
        height: '100%',
      },
      '.cm-content': {
        caretColor: 'var(--text-primary)',
        padding: '8px 0',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: 'var(--text-primary)',
        borderLeftWidth: '1.5px',
      },
      '.cm-gutters': {
        backgroundColor: 'var(--bg-editor)',
        color: 'var(--text-muted)',
        borderRight: '1px solid var(--border-subtle)',
        userSelect: 'none',
        minWidth: '38px',
      },
      '.cm-lineNumbers .cm-gutterElement': {
        padding: '0 8px 0 6px',
        textAlign: 'right',
        fontSize: '11px',
      },
      '.cm-activeLine': {
        backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.035)' : 'rgba(37,99,235,0.045)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.055)' : 'rgba(37,99,235,0.08)',
        color: 'var(--text-primary)',
        fontWeight: '500',
      },
      '&.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: 'var(--bg-selected)',
      },
      '.cm-tooltip': {
        backgroundColor: 'var(--bg-panel-alt)',
        border: '1px solid var(--border)',
        borderRadius: '6px',
        boxShadow: 'var(--shadow-menu)',
        color: 'var(--text-primary)',
        overflow: 'hidden',
      },
      '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
        padding: '3px 8px',
      },
      '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: 'var(--accent)',
        color: 'var(--text-inverse)',
      },
      '.cm-matchingBracket': {
        backgroundColor: 'var(--accent-soft)',
        outline: '1px solid var(--accent)',
        borderRadius: '2px',
      },
    },
    { dark: mode === 'dark' },
  );
}

function buildSQLNamespace(schema: SchemaResponse | null): SQLNamespace {
  if (!schema) return {};
  const ns: Record<string, string[] | Record<string, string[]>> = {};
  for (const sc of schema.schemas) {
    const schemaTables: Record<string, string[]> = {};
    for (const tbl of sc.tables) {
      const cols = tbl.columns.map((c) => c.name);
      schemaTables[tbl.name] = cols;
      if (sc.name === 'public' || !(tbl.name in ns)) {
        ns[tbl.name] = cols;
      }
    }
    ns[sc.name] = schemaTables;
  }
  return ns;
}

function readCursorPosition(state: EditorState): CursorPosition {
  const sel = state.selection.main;
  const lineInfo = state.doc.lineAt(sel.head);
  return {
    line: lineInfo.number,
    col: sel.head - lineInfo.from + 1,
    selectedChars: sel.to - sel.from,
  };
}

export function SqlEditor({
  tabId,
  value,
  theme,
  schema,
  onChange,
  onRunStatement,
  onCursorChange,
}: SqlEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRunStatement);
  const onCursorRef = useRef(onCursorChange);
  const themeCompartment = useRef(new Compartment());
  const sqlCompartment = useRef(new Compartment());

  onChangeRef.current = onChange;
  onRunRef.current = onRunStatement;
  onCursorRef.current = onCursorChange;

  const sqlNamespace = useMemo(() => buildSQLNamespace(schema), [schema]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const handleExternalRun = () => {
      const view = viewRef.current;
      if (!view) return;
      const sel = view.state.selection.main;
      const stmt = extractActiveStatement(view.state.doc.toString(), sel.from, sel.to);
      if (stmt) onRunRef.current(stmt);
    };

    el.addEventListener('datacc-run-active', handleExternalRun);
    return () => el.removeEventListener('datacc-run-active', handleExternalRun);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        syntaxHighlighting(sqlHighlightStyle),
        themeCompartment.current.of(buildEditorTheme(theme)),
        sqlCompartment.current.of(
          sql({
            dialect: PostgreSQL,
            schema: sqlNamespace,
            upperCaseKeywords: false,
          }),
        ),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: (view) => {
              const sel = view.state.selection.main;
              const stmt = extractActiveStatement(view.state.doc.toString(), sel.from, sel.to);
              if (stmt) onRunRef.current(stmt);
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...historyKeymap,
          ...defaultKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.docChanged || update.selectionSet) {
            onCursorRef.current?.(readCursorPosition(update.state));
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    onCursorRef.current?.(readCursorPosition(view.state));

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(buildEditorTheme(theme)),
    });
  }, [theme]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: sqlCompartment.current.reconfigure(
        sql({
          dialect: PostgreSQL,
          schema: sqlNamespace,
          upperCaseKeywords: false,
        }),
      ),
    });
  }, [sqlNamespace]);

  return <div className="editor-host" data-tab-editor={tabId} ref={hostRef} />;
}
