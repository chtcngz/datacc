import { useEffect, useRef, useState } from 'react';
import { writeClipboard } from '../clipboard';
import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { standardKeymap } from '@codemirror/commands';
import { intellijKeys } from '../editorKeys';
import type { TableDDLResponse, ThemeMode } from '../types';
import { ConsoleIcon, CopyIcon, RefreshIcon, TableDataIcon } from './Icons';
import { keyHint } from '../keyHint';

interface DdlViewerProps {
  ddlData: TableDDLResponse | null;
  loading: boolean;
  error: string | null;
  theme: ThemeMode;
  onRefresh: () => void;
  onSwitchToData: () => void;
  onOpenInConsole: (title: string, sql: string) => void;
}

const DDL_KEYWORDS = new Set([
  'create', 'table', 'foreign', 'primary', 'key', 'not', 'null', 'unique', 'default',
  'false', 'true', 'alter', 'owner', 'to', 'constraint', 'references', 'check', 'on',
  'delete', 'update', 'cascade', 'restrict', 'index', 'using', 'view', 'or', 'replace',
  'materialized', 'as', 'serial', 'bigserial', 'smallserial', 'integer', 'int', 'int4',
  'bigint', 'int8', 'smallint', 'int2', 'text', 'varchar', 'character', 'varying',
  'char', 'boolean', 'bool', 'date', 'timestamp', 'with', 'without', 'time', 'zone',
  'numeric', 'decimal', 'real', 'double', 'precision', 'uuid', 'json', 'jsonb', 'bytea',
  'btree', 'hash', 'gin', 'gist', 'brin',
]);

const decoComment = Decoration.mark({ class: 'ddl-comment' });
const decoKw = Decoration.mark({ class: 'ddl-kw' });
const decoColName = Decoration.mark({ class: 'ddl-col-name' });
const decoString = Decoration.mark({ class: 'ddl-string' });
const decoNumber = Decoration.mark({ class: 'ddl-number' });

function buildDdlDecorations(state: EditorState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let inTableBody = false;

  for (let i = 1; i <= state.doc.lines; i++) {
    const line = state.doc.line(i);
    const text = line.text;
    const trimmed = text.trim();

    if (trimmed.startsWith('--')) {
      builder.add(line.from, line.to, decoComment);
      continue;
    }

    if (/^\s*\(\s*$/.test(text)) {
      inTableBody = true;
      continue;
    }
    if (/^\s*\)\s*;?\s*$/.test(text)) {
      inTableBody = false;
      continue;
    }

    const tokenRe = /'(?:''|[^'])*'|\b\d+(?:\.\d+)?\b|[A-Za-z_][A-Za-z0-9_]*|"[^"]+"/g;
    let firstTokenOnLine = true;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(text)) !== null) {
      const tok = m[0];
      const start = line.from + m.index;
      const end = start + tok.length;
      const lower = tok.toLowerCase();

      if (tok.startsWith("'")) {
        builder.add(start, end, decoString);
      } else if (/^\d/.test(tok)) {
        builder.add(start, end, decoNumber);
      } else if (
        inTableBody &&
        firstTokenOnLine &&
        /^\s{2,4}[^\s]/.test(text) &&
        !DDL_KEYWORDS.has(lower)
      ) {
        builder.add(start, end, decoColName);
      } else if (DDL_KEYWORDS.has(lower)) {
        builder.add(start, end, decoKw);
      }
      firstTokenOnLine = false;
    }
  }

  return builder.finish();
}

const ddlHighlightPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDdlDecorations(view.state);
    }
    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.decorations = buildDdlDecorations(update.state);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

function buildDdlTheme(mode: ThemeMode) {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: 'var(--bg-editor)',
        color: 'var(--text-primary)',
        height: '100%',
        fontSize: 'var(--code-size)',
      },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        lineHeight: 'var(--code-line)',
      },
      '.cm-content': {
        padding: '8px 0',
      },
      '.cm-gutters': {
        backgroundColor: 'var(--bg-editor)',
        color: 'var(--text-muted)',
        borderRight: '1px solid var(--border-subtle)',
        userSelect: 'none',
        minWidth: '46px',
      },
      '.cm-lineNumbers .cm-gutterElement': {
        padding: '0 12px 0 8px',
        textAlign: 'right',
        fontSize: 'calc(var(--code-size) - 1px)',
      },
      '.cm-activeLine': {
        backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.025)' : 'rgba(26,138,74,0.04)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.045)' : 'rgba(26,138,74,0.08)',
        color: 'var(--text-primary)',
      },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: mode === 'dark' ? '#2f431f !important' : '#c4e8d1 !important',
      },
    },
    { dark: mode === 'dark' },
  );
}

export function DdlViewer({
  ddlData,
  loading,
  error,
  theme,
  onRefresh,
  onSwitchToData,
  onOpenInConsole,
}: DdlViewerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const [copied, setCopied] = useState(false);

  const ddlText = ddlData?.ddl ?? '';

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({
      doc: ddlText,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        // Takes the focus, for the selection keys and Ctrl+C.
        EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': 'DDL' }),
        intellijKeys(),
        keymap.of(standardKeymap),
        ddlHighlightPlugin,
        themeCompartment.current.of(buildDdlTheme(theme)),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== ddlText) {
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: ddlText },
      });
    }
  }, [ddlText]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure(buildDdlTheme(theme)),
    });
  }, [theme]);

  const handleCopy = async () => {
    if (!ddlText) return;
    try {
      await writeClipboard(ddlText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures in restricted iframes.
    }
  };

  return (
    <div className="ddl-viewer">
      <div className="ddl-toolbar">
        <div className="ddl-toolbar-left">
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh DDL"
          >
            <RefreshIcon size={13} />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onSwitchToData}
            title={keyHint('Switch to Data Grid (Ctrl+B)')}
          >
            <TableDataIcon size={13} />
          </button>
          {ddlData && (
            <span className="ddl-title-chip">
              {ddlData.schema}.{ddlData.table} · DDL
            </span>
          )}
        </div>
        <div className="ddl-toolbar-right">
          <button
            type="button"
            className="btn"
            style={{ height: 22, padding: '0 8px' }}
            disabled={!ddlText}
            onClick={() => void handleCopy()}
          >
            <CopyIcon size={11} />
            <span>{copied ? 'Copied' : 'Copy DDL'}</span>
          </button>
          <button
            type="button"
            className="btn"
            style={{ height: 22, padding: '0 8px' }}
            disabled={!ddlText || !ddlData}
            onClick={() => ddlData && onOpenInConsole(`DDL ${ddlData.table}`, ddlText)}
          >
            <ConsoleIcon size={11} />
            <span>Open in Console</span>
          </button>
        </div>
      </div>

      {error && <div className="inline-banner error">{error}</div>}
      {loading && !ddlText && (
        <div className="results-empty">
          <span className="spinner" />
          <span>Generating DDL…</span>
        </div>
      )}
      <div
        className="ddl-editor-host"
        ref={hostRef}
        style={{ display: loading && !ddlText ? 'none' : 'block' }}
      />
    </div>
  );
}
