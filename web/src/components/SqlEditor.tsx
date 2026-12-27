import { useEffect, useMemo, useRef } from 'react';
import { Compartment, type EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField, Prec } from '@codemirror/state';
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search';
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
import { defaultKeymap, history, historyKeymap, indentWithTab, selectParentSyntax } from '@codemirror/commands';
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionStatus,
  selectedCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import {
  HighlightStyle,
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  foldService,
  syntaxHighlighting,
  syntaxTree,
} from '@codemirror/language';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import { tags as t } from '@lezer/highlight';
import type { SchemaResponse, ThemeMode } from '../types';
import { findTable, objectAt, parseTableRefs, type SqlObject } from '../sqlObjects';
import { sqlNames } from '../sqlNames';
import { errorRange, extractActiveStatement, findActiveStatementSpan } from '../sqlStatement';

export interface CursorPosition {
  line: number;
  col: number;
  selectedChars: number;
}

export interface RunError {
  sql: string;
  from: number;
  position: number;
  message: string;
}

interface SqlEditorProps {
  tabId: string;
  value: string;
  theme: ThemeMode;
  schema: SchemaResponse | null;
  connectionLabel?: string;
  activeSchema?: string;
  onChange: (value: string) => void;
  /** `from` is where the SQL stands in the text. */
  onRunStatement: (sqlText: string, from: number, how: 'run' | 'explain') => void;
  /** The server's error of the last run, to mark in the text. */
  runError?: RunError | null;
  onCursorChange?: (pos: CursorPosition) => void;
  onErrorCountChange?: (count: number) => void;
  /** Shows the table or column under the cursor: its rows, its DDL or its description. */
  onShowObject?: (object: SqlObject, how: 'data' | 'ddl' | 'doc') => void;
}

type DGKind = 'table' | 'view' | 'column' | 'pk' | 'schema' | 'keyword' | 'function';

interface DGCompletion extends Completion {
  dgKind: DGKind;
  dgQualifier?: string;
  dgSource?: string;
}

const setGrownFrom = StateEffect.define<EditorSelection[]>();

/** The selections that Ctrl+W grew from, until the text or selection changes in another way. */
const grownFrom = StateField.define<EditorSelection[]>({
  create: () => [],
  update(stack, tr) {
    for (const effect of tr.effects) if (effect.is(setGrownFrom)) return effect.value;
    return tr.docChanged || tr.selection ? [] : stack;
  },
});

function growSelection(view: EditorView): boolean {
  const { state } = view;
  let next: EditorSelection | null = null;
  selectParentSyntax({ state, dispatch: (tr) => (next = tr.newSelection) });
  if (next) {
    view.dispatch({
      selection: next,
      effects: setGrownFrom.of([...state.field(grownFrom), state.selection]),
      userEvent: 'select',
    });
  }
  return true;
}

function shrinkSelection(view: EditorView): boolean {
  const stack = view.state.field(grownFrom);
  const last = stack.at(-1);
  if (last) {
    view.dispatch({
      selection: last,
      effects: setGrownFrom.of(stack.slice(0, -1)),
      scrollIntoView: true,
      userEvent: 'select',
    });
  }
  return true;
}

/** Lets a list or subquery in parentheses fold; the grammar only folds statements and comments. */
const foldParens = foldService.of((state, lineStart, lineEnd) => {
  let range: { from: number; to: number } | null = null;
  syntaxTree(state).iterate({
    from: lineStart,
    to: lineEnd,
    enter: (node) => {
      if (range) return false;
      if (node.name === 'Parens' && node.from >= lineStart && node.to > lineEnd) {
        range = { from: node.from + 1, to: node.to - 1 };
      }
      return undefined;
    },
  });
  return range;
});

const setErrorMark = StateEffect.define<{ from: number; to: number; message: string } | null>();

/** Underlines where the server found the error, until that text is edited or run again. */
const errorMarkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    let next = marks.map(tr.changes);
    if (tr.docChanged) {
      marks.between(0, tr.startState.doc.length, (from, to) => {
        if (tr.changes.touchesRange(from, to)) next = Decoration.none;
      });
    }
    for (const effect of tr.effects) {
      if (!effect.is(setErrorMark)) continue;
      next = effect.value
        ? Decoration.set([
            Decoration.mark({ class: 'cm-sql-error', attributes: { title: effect.value.message } }).range(
              effect.value.from,
              effect.value.to,
            ),
          ])
        : Decoration.none;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function markOf(error: RunError | null, doc: string) {
  // The text may have changed since the run.
  if (!error || doc.slice(error.from, error.from + error.sql.length) !== error.sql) return null;
  const range = errorRange(error.sql, error.position);
  return range && { from: error.from + range.from, to: error.from + range.to, message: error.message };
}

const PG_KEYWORDS = [
  'select', 'from', 'where', 'order by', 'group by', 'having', 'limit', 'offset',
  'join', 'left join', 'right join', 'inner join', 'full outer join', 'cross join',
  'on', 'using', 'as', 'and', 'or', 'not', 'in', 'not in', 'is null', 'is not null',
  'like', 'ilike', 'not ilike', 'between', 'distinct', 'all', 'union', 'union all',
  'intersect', 'except', 'exists', 'not exists', 'case', 'when', 'then', 'else', 'end',
  'asc', 'desc', 'nulls first', 'nulls last', 'cast', 'true', 'false', 'null',
  'insert into', 'values', 'update', 'set', 'delete from', 'returning', 'with',
  'on conflict', 'do nothing', 'do update set', 'create table', 'alter table', 'drop table',
  'explain analyze', 'truncate', 'filter', 'over', 'partition by',
];

const PG_FUNCTIONS = [
  'count(*)', 'count', 'sum', 'avg', 'min', 'max', 'coalesce', 'nullif',
  'now()', 'current_timestamp', 'current_date', 'date_trunc', 'extract',
  'lower', 'upper', 'trim', 'length', 'substring', 'concat', 'replace',
  'round', 'abs', 'ceil', 'floor', 'jsonb_build_object', 'jsonb_agg', 'array_agg',
  'string_agg', 'row_number()', 'rank()', 'dense_rank()',
];

const AC_TIPS = [
  'Press Ctrl+. to choose the selected (or first) suggestion and insert a dot afterwards',
  'Ctrl+Down and Ctrl+Up will move caret down and up in the editor',
  'Press Ctrl+Enter to execute the statement under the cursor',
  'Press Ctrl+Space anytime to open schema-aware SQL completion',
];

let sharedTipIndex = 0;

function makeIconSVG(kind: DGKind): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  };

  if (kind === 'table') {
    add('rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.2' });
    add('path', { d: 'M2 6h12M6 6v7.5' });
  } else if (kind === 'view') {
    add('path', { d: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z' });
    add('circle', { cx: '8', cy: '8', r: '1.8' });
  } else if (kind === 'pk') {
    add('circle', { cx: '5.2', cy: '8', r: '2.6' });
    add('path', { d: 'M7.8 8H14M11.5 8v2.2M13.5 8v1.6' });
  } else if (kind === 'column') {
    add('rect', { x: '5', y: '2.5', width: '6', height: '11', rx: '1' });
    add('path', { d: 'M5 6h6M5 9.5h6' });
  } else if (kind === 'schema') {
    add('path', { d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5Z' });
  } else if (kind === 'function') {
    add('path', { d: 'M10.5 3.5c-1.4 0-2 .8-2.2 2L7.2 12c-.2 1-.7 1.5-1.7 1.5M5.2 7.5h4.8' });
  }
  return svg;
}

const sqlHighlightStyle = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--syntax-keyword)', fontWeight: '500' },
  { tag: [t.typeName, t.standard(t.typeName)], color: 'var(--syntax-type)' },
  { tag: t.string, color: 'var(--syntax-string)' },
  // A name in double quotes is a name, not a text.
  { tag: t.special(t.string), color: 'var(--syntax-ident)' },
  { tag: [t.number, t.integer, t.float, t.bool], color: 'var(--syntax-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syntax-func)' },
  { tag: [t.operator, t.punctuation], color: 'var(--syntax-operator)' },
  { tag: [t.name, t.variableName, t.propertyName], color: 'var(--syntax-ident)' },
]);

const nameMark = Decoration.mark({ class: 'cm-sql-name' });

/** Shows names that are also keywords (name, type, date) as the names they are. */
const namePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.find(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = this.find(update.view);
      }
    }
    find({ state, viewport }: EditorView): DecorationSet {
      const names = sqlNames(
        syntaxTree(state),
        (from, to) => state.sliceDoc(from, to),
        // A little more, for the words around the first and the last one.
        Math.max(0, viewport.from - 200),
        Math.min(state.doc.length, viewport.to + 200),
      );
      return Decoration.set(names.map((n) => nameMark.range(n.from, n.to)));
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function buildEditorTheme(mode: ThemeMode) {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: 'var(--bg-editor)',
        color: 'var(--text-primary)',
        height: '100%',
        fontSize: '13px',
      },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        lineHeight: '21px',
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
        minWidth: '42px',
      },
      '.cm-lineNumbers .cm-gutterElement': {
        padding: '0 10px 0 8px',
        textAlign: 'right',
        fontSize: '12px',
      },
      '.cm-foldGutter .cm-gutterElement': {
        color: 'var(--text-muted)',
        cursor: 'pointer',
        padding: '0 3px 0 0',
      },
      '.cm-foldPlaceholder': {
        backgroundColor: 'var(--accent-soft)',
        border: '1px solid var(--border)',
        color: 'var(--text-secondary)',
        padding: '0 5px',
      },
      '.cm-activeLine': {
        backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.025)' : 'rgba(26,138,74,0.04)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.045)' : 'rgba(26,138,74,0.08)',
        color: 'var(--text-primary)',
        fontWeight: '500',
      },
      '&.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: 'var(--bg-selected)',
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

/**
 * Highlights the active SQL statement under the cursor with DataGrip's subtle green frame.
 */
const activeStatementPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) {
        this.decorations = this.build(update.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      const doc = view.state.doc;
      const text = doc.toString();
      if (!text.trim()) return builder.finish();
      const head = view.state.selection.main.head;
      const span = findActiveStatementSpan(text, head);
      if (!span || span.to <= span.from) return builder.finish();

      const startLine = doc.lineAt(span.from);
      const endLine = doc.lineAt(Math.max(span.from, span.to - 1));

      if (startLine.number === endLine.number) {
        builder.add(span.from, span.to, Decoration.mark({ class: 'cm-active-stmt' }));
      } else {
        for (let ln = startLine.number; ln <= endLine.number; ln++) {
          const line = doc.line(ln);
          const posClass =
            ln === startLine.number
              ? 'cm-active-stmt-line cm-active-stmt-first'
              : ln === endLine.number
                ? 'cm-active-stmt-line cm-active-stmt-last'
                : 'cm-active-stmt-line cm-active-stmt-mid';
          builder.add(line.from, line.from, Decoration.line({ class: posClass }));
        }
      }
      return builder.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

function countSqlSyntaxErrors(text: string): number {
  let errors = 0;
  let parens = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        while (i < text.length && text[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i++;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
      } else if (ch === '"') {
        inDouble = true;
      } else if (ch === '(') {
        parens++;
      } else if (ch === ')') {
        if (parens === 0) errors++;
        else parens--;
      }
    } else if (inSingle) {
      if (ch === "'" && next === "'") {
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
    } else if (inDouble) {
      if (ch === '"' && next === '"') {
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
    }
  }
  if (inSingle) errors++;
  if (inDouble) errors++;
  if (parens !== 0) errors++;
  return errors;
}

function buildDataGripCompletionSource(
  getMeta: () => { schema: SchemaResponse | null; connectionLabel: string; activeSchema: string },
) {
  return (context: CompletionContext): CompletionResult | null => {
    const { schema, connectionLabel, activeSchema } = getMeta();
    const docText = context.state.doc.toString();
    const before = docText.slice(0, context.pos);

    const dotMatch = context.matchBefore(/([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z0-9_]*)$/);
    const wordMatch = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*$/);

    const isAfterClauseSpace = /\b(?:from|join|update|into|select|where|order\s+by|group\s+by|having|set|on)\s+$/i.test(before);
    const isAfterTableClause = /\b(?:from|join|update|into)\s+(?:[A-Za-z_][A-Za-z0-9_]*)?$/i.test(before);

    if (!dotMatch && !wordMatch && !isAfterClauseSpace && !context.explicit) {
      return null;
    }

    const dbName = schema?.database || '';
    const sourceTag = connectionLabel || (dbName ? `${dbName}` : '');

    // Case 1: "<prefix>." -> columns of matching table/alias OR tables of matching schema
    if (dotMatch) {
      const prefix = dotMatch.text.slice(0, dotMatch.text.indexOf('.'));
      const dotPos = dotMatch.from + prefix.length + 1;
      const options: DGCompletion[] = [];

      // Check alias/table in active statement first.
      const refs = parseTableRefs(docText);
      const refMatch = refs.find(
        (r) =>
          (r.alias && r.alias.toLowerCase() === prefix.toLowerCase()) ||
          r.table.toLowerCase() === prefix.toLowerCase(),
      );
      const resolvedTable = refMatch
        ? findTable(schema, refMatch.table, refMatch.schema, activeSchema)
        : findTable(schema, prefix, undefined, activeSchema);

      if (resolvedTable) {
        for (const col of resolvedTable.table.columns) {
          options.push({
            label: col.name,
            type: col.isPrimaryKey ? 'constant' : 'property',
            boost: col.isPrimaryKey ? 95 : 85,
            dgKind: col.isPrimaryKey ? 'pk' : 'column',
            dgQualifier: col.type,
            dgSource: `${resolvedTable.table.name}`,
          });
        }
      }

      // Check schema name -> tables/views in schema
      const scMatch = schema?.schemas.find((s) => s.name.toLowerCase() === prefix.toLowerCase());
      if (scMatch) {
        for (const tbl of scMatch.tables) {
          const isView = tbl.kind === 'view' || tbl.kind === 'matview';
          options.push({
            label: tbl.name,
            type: 'class',
            boost: 80,
            dgKind: isView ? 'view' : 'table',
            dgQualifier: `(${dbName}.${scMatch.name})`,
            dgSource: sourceTag,
          });
        }
      }

      if (options.length === 0) return null;
      return { from: dotPos, options, validFor: /^[A-Za-z0-9_]*$/ };
    }

    const from = wordMatch ? wordMatch.from : context.pos;
    const options: DGCompletion[] = [];
    const seen = new Set<string>();

    const addTables = (boostBase: number) => {
      if (!schema) return;
      for (const sc of schema.schemas) {
        const isPreferred = sc.name === activeSchema || sc.name === 'public';
        for (const tbl of sc.tables) {
          const isView = tbl.kind === 'view' || tbl.kind === 'matview';
          const key = `t:${sc.name}.${tbl.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          options.push({
            label: tbl.name,
            type: 'class',
            boost: isPreferred ? boostBase : boostBase - 15,
            dgKind: isView ? 'view' : 'table',
            dgQualifier: `(${dbName}.${sc.name})`,
            dgSource: sourceTag,
          });
        }
        const sKey = `s:${sc.name}`;
        if (!seen.has(sKey)) {
          seen.add(sKey);
          options.push({
            label: sc.name,
            type: 'namespace',
            boost: isPreferred ? boostBase - 20 : boostBase - 35,
            dgKind: 'schema',
            dgQualifier: `(${dbName})`,
            dgSource: sourceTag,
          });
        }
      }
    };

    if (isAfterTableClause) {
      addTables(95);
    } else {
      // Keywords
      for (const kw of PG_KEYWORDS) {
        options.push({
          label: kw,
          type: 'keyword',
          boost: 70,
          dgKind: 'keyword',
        });
      }

      // Columns from tables referenced in active statement
      const activeSpan = findActiveStatementSpan(docText, context.pos);
      const refs = parseTableRefs(activeSpan?.sql ?? docText);
      for (const ref of refs) {
        const resolved = findTable(schema, ref.table, ref.schema, activeSchema);
        if (!resolved) continue;
        for (const col of resolved.table.columns) {
          const key = `c:${col.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          options.push({
            label: col.name,
            type: col.isPrimaryKey ? 'constant' : 'property',
            boost: col.isPrimaryKey ? 92 : 88,
            dgKind: col.isPrimaryKey ? 'pk' : 'column',
            dgQualifier: col.type,
            dgSource: resolved.table.name,
          });
        }
      }

      // Functions
      for (const fn of PG_FUNCTIONS) {
        options.push({
          label: fn,
          type: 'function',
          boost: 55,
          dgKind: 'function',
        });
      }

      // Tables & schemas
      addTables(60);
    }

    return {
      from,
      options,
      validFor: /^[A-Za-z0-9_]*$/,
    };
  };
}

function attachTipFooter(tooltipEl: HTMLElement) {
  if (tooltipEl.querySelector('.dg-ac-footer')) return;
  const footer = document.createElement('div');
  footer.className = 'dg-ac-footer';

  const tipSpan = document.createElement('span');
  tipSpan.className = 'dg-ac-tip-text';
  tipSpan.textContent = AC_TIPS[sharedTipIndex % AC_TIPS.length];

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'dg-ac-next-tip';
  nextBtn.textContent = 'Next Tip';
  nextBtn.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    sharedTipIndex = (sharedTipIndex + 1) % AC_TIPS.length;
    tipSpan.textContent = AC_TIPS[sharedTipIndex];
  });

  footer.appendChild(tipSpan);
  footer.appendChild(nextBtn);
  tooltipEl.appendChild(footer);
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
  connectionLabel = '',
  activeSchema = 'public',
  onChange,
  onRunStatement,
  runError = null,
  onCursorChange,
  onErrorCountChange,
  onShowObject,
}: SqlEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRunStatement);
  const onCursorRef = useRef(onCursorChange);
  const onErrorCountRef = useRef(onErrorCountChange);
  const onShowObjectRef = useRef(onShowObject);
  const metaRef = useRef({ schema, connectionLabel, activeSchema });
  const themeCompartment = useRef(new Compartment());

  onChangeRef.current = onChange;
  onRunRef.current = onRunStatement;
  onCursorRef.current = onCursorChange;
  onErrorCountRef.current = onErrorCountChange;
  onShowObjectRef.current = onShowObject;
  metaRef.current = { schema, connectionLabel, activeSchema };

  const completionSource = useMemo(() => buildDataGripCompletionSource(() => metaRef.current), []);

  // Inject DataGrip tip footer into CodeMirror autocomplete tooltip.
  useEffect(() => {
    const observer = new MutationObserver(() => {
      document.querySelectorAll<HTMLElement>('.cm-tooltip-autocomplete').forEach(attachTipFooter);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const handleExternalRun = (e: Event) => {
      const view = viewRef.current;
      if (!view) return;
      const sel = view.state.selection.main;
      const stmt = extractActiveStatement(view.state.doc.toString(), sel.from, sel.to);
      if (stmt) onRunRef.current(stmt.sql, stmt.from, (e as CustomEvent).detail === 'explain' ? 'explain' : 'run');
    };

    el.addEventListener('datacc-run-active', handleExternalRun);
    return () => el.removeEventListener('datacc-run-active', handleExternalRun);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const showObject = (how: 'data' | 'ddl' | 'doc') => (view: EditorView) => {
      const { schema: meta, activeSchema: inSchema } = metaRef.current;
      const found = objectAt(view.state.doc.toString(), view.state.selection.main.head, meta, inSchema);
      if (found) onShowObjectRef.current?.(found, how);
      return true;
    };

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        codeFolding(),
        foldGutter(),
        foldParens,
        grownFrom,
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        bracketMatching(),
        closeBrackets(),
        activeStatementPlugin,
        errorMarkField,
        search({ top: true }),
        highlightSelectionMatches(),
        sql({ dialect: PostgreSQL, upperCaseKeywords: false }),
        autocompletion({
          activateOnTyping: true,
          maxRenderedOptions: 40,
          closeOnBlur: true,
          icons: false,
          override: [completionSource],
          addToOptions: [
            {
              position: 10,
              render: (completion) => {
                const dg = completion as DGCompletion;
                const wrap = document.createElement('span');
                wrap.className = `dg-ac-icon dg-ac-${dg.dgKind || 'keyword'}`;
                if (dg.dgKind && dg.dgKind !== 'keyword') {
                  wrap.appendChild(makeIconSVG(dg.dgKind));
                }
                return wrap;
              },
            },
            {
              position: 50,
              render: (completion) => {
                const dg = completion as DGCompletion;
                if (!dg.dgQualifier) return null;
                const span = document.createElement('span');
                span.className = 'dg-ac-qualifier';
                span.textContent = dg.dgQualifier;
                return span;
              },
            },
            {
              position: 80,
              render: (completion) => {
                const dg = completion as DGCompletion;
                if (!dg.dgSource) return null;
                const span = document.createElement('span');
                span.className = 'dg-ac-source';
                span.textContent = dg.dgSource;
                return span;
              },
            },
          ],
        }),
        syntaxHighlighting(sqlHighlightStyle),
        // Inside the other marks, or the frame of the active statement is cut at each name.
        Prec.highest(namePlugin),
        themeCompartment.current.of(buildEditorTheme(theme)),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: (view) => {
              const sel = view.state.selection.main;
              const stmt = extractActiveStatement(view.state.doc.toString(), sel.from, sel.to);
              if (stmt) onRunRef.current(stmt.sql, stmt.from, 'run');
              return true;
            },
          },
          {
            key: 'Ctrl-.',
            run: (view) => {
              if (completionStatus(view.state) === 'active') {
                const picked = selectedCompletion(view.state);
                if (picked) {
                  acceptCompletion(view);
                  const pos = view.state.selection.main.head;
                  view.dispatch({
                    changes: { from: pos, to: pos, insert: '.' },
                    selection: { anchor: pos + 1 },
                  });
                  startCompletion(view);
                  return true;
                }
              }
              return false;
            },
          },
          {
            key: 'Ctrl-Space',
            run: startCompletion,
          },
          { key: 'Mod-b', run: showObject('ddl') },
          { key: 'Ctrl-q', run: showObject('doc') },
          { key: 'F4', run: showObject('data') },
          // In a browser tab Ctrl+W closes the tab before the page sees it, hence the second key.
          { key: 'Mod-w', run: growSelection },
          { win: 'Shift-Alt-ArrowRight', linux: 'Shift-Alt-ArrowRight', run: growSelection },
          { win: 'Shift-Alt-ArrowLeft', linux: 'Shift-Alt-ArrowLeft', run: shrinkSelection },
          ...foldKeymap,
          { key: 'Mod-r', run: openSearchPanel, scope: 'editor search-panel' },
          ...searchKeymap,
          ...closeBracketsKeymap,
          ...historyKeymap,
          ...defaultKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const text = update.state.doc.toString();
            onChangeRef.current(text);
            onErrorCountRef.current?.(countSqlSyntaxErrors(text));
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
    onErrorCountRef.current?.(countSqlSyntaxErrors(value));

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
    if (view) view.dispatch({ effects: setErrorMark.of(markOf(runError, view.state.doc.toString())) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, runError?.sql, runError?.from, runError?.position]);

  return <div className="editor-host" data-tab-editor={tabId} ref={hostRef} />;
}
