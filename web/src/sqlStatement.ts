export interface StatementSpan {
  sql: string;
  from: number;
  to: number;
}

/**
 * Blanks out what is not SQL code, keeping every offset: comments (line, and block, which
 * PostgreSQL nests), string literals ('…', E'…', $tag$…$tag$) and quoted identifiers.
 */
export function maskSql(text: string): string {
  const len = text.length;
  let out = '';
  let i = 0;
  const blankTo = (end: number) => {
    const stop = Math.min(end, len);
    out += text.slice(i, stop).replace(/[^\n]/g, ' ');
    i = stop;
  };

  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '-' && next === '-') {
      const eol = text.indexOf('\n', i);
      blankTo(eol === -1 ? len : eol);
      continue;
    }

    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < len && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (text[j] === '*' && text[j + 1] === '/') {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      blankTo(j);
      continue;
    }

    if (ch === "'" || ch === '"') {
      const backslashes = ch === "'" && /(^|[^A-Za-z0-9_$])[eE]$/.test(text.slice(Math.max(0, i - 2), i));
      let j = i + 1;
      while (j < len) {
        if (backslashes && text[j] === '\\') j += 2;
        else if (text[j] !== ch) j++;
        else if (text[j + 1] === ch) j += 2;
        else break;
      }
      blankTo(j + 1);
      continue;
    }

    if (ch === '$' && !/[A-Za-z0-9_$]/.test(text[i - 1] ?? '')) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 80))?.[0];
      if (tag) {
        const close = text.indexOf(tag, i + tag.length);
        blankTo(close === -1 ? len : close + tag.length);
        continue;
      }
    }

    out += ch;
    i++;
  }
  return out;
}

/**
 * Splits SQL into its semicolon-delimited statements. The comments before a statement belong to
 * it; comments with no statement after them are dropped.
 */
export function splitStatements(text: string): StatementSpan[] {
  const code = maskSql(text);
  const spans: StatementSpan[] = [];
  let start = 0;
  while (start < text.length) {
    const semicolon = code.indexOf(';', start);
    const end = semicolon === -1 ? text.length : semicolon;
    const raw = text.slice(start, end);
    // A lone string literal or quoted name is masked too, so look for anything but comments.
    if (raw.trim() && !isOnlyComments(raw, code.slice(start, end))) {
      const from = start + raw.length - raw.trimStart().length;
      const sql = raw.trim();
      spans.push({ sql, from, to: from + sql.length });
    }
    start = end + 1;
  }
  return spans;
}

function isOnlyComments(raw: string, code: string): boolean {
  return !code.trim() && /^\s*(--|\/\*)/.test(raw);
}

/**
 * Finds the active statement span containing (or immediately preceding) `pos`.
 * Returns null if the document contains no statements.
 */
export function findActiveStatementSpan(docText: string, pos: number): StatementSpan | null {
  const statements = splitStatements(docText);
  if (statements.length === 0) {
    return null;
  }
  for (const s of statements) {
    if (pos >= s.from && pos <= s.to) {
      return s;
    }
  }
  let chosen = statements[0];
  for (const s of statements) {
    if (s.to <= pos) {
      chosen = s;
    } else {
      break;
    }
  }
  return chosen;
}

/**
 * Returns the SQL to execute for Ctrl+Enter / Cmd+Enter, and where it stands in the document:
 * - If selection is non-empty, the selected text.
 * - Otherwise, the single statement containing (or immediately preceding) the cursor.
 */
export function extractActiveStatement(
  docText: string,
  selFrom: number,
  selTo: number,
): StatementSpan | null {
  if (selTo <= selFrom) return findActiveStatementSpan(docText, selFrom);
  const raw = docText.slice(selFrom, selTo);
  const sql = raw.trim();
  if (!sql) return null;
  const from = selFrom + raw.length - raw.trimStart().length;
  return { sql, from, to: from + sql.length };
}

/** The code outside parentheses, in lower case: a statement's own clauses, not its subqueries'. */
function topLevelCode(statement: string): string {
  let depth = 0;
  let out = '';
  for (const ch of maskSql(statement).toLowerCase()) {
    if (ch === '(') depth++;
    out += depth === 0 ? ch : ' ';
    if (ch === ')') depth = Math.max(0, depth - 1);
  }
  return out;
}

/** The UPDATE and DELETE statements with no WHERE of their own, which change every row. */
export function unboundedStatements(text: string): { verb: 'UPDATE' | 'DELETE'; sql: string }[] {
  const found: { verb: 'UPDATE' | 'DELETE'; sql: string }[] = [];
  for (const { sql } of splitStatements(text)) {
    const code = topLevelCode(sql).trim();
    const verb = /^(?:with\b.*?\b)?(update|delete)\b/s.exec(code)?.[1];
    if (!verb || (code.startsWith('with') && /\b(select|insert|merge)\b/.test(code))) continue;
    if (!/\bwhere\b/.test(code)) found.push({ verb: verb === 'update' ? 'UPDATE' : 'DELETE', sql });
  }
  return found;
}

export interface HeavyStatement {
  sql: string;
  why: string;
}

/** Statements that a server which others depend on can suffer from. */
export function heavyStatements(text: string): HeavyStatement[] {
  const found: HeavyStatement[] = [];
  for (const { sql } of splitStatements(text)) {
    const code = topLevelCode(sql).trim();
    if (
      /^(alter|drop|truncate|cluster|lock|reindex)\b/.test(code) ||
      /^vacuum\b.*\bfull\b/s.test(maskSql(sql).toLowerCase().trim()) ||
      (/^(create\s+(unique\s+)?index|refresh\s+materialized)\b/.test(code) && !/\bconcurrently\b/.test(code))
    ) {
      found.push({ sql, why: 'This locks the table. Everyone who uses it waits until it is done:' });
    } else if (/^select\b.*\bfrom\b/s.test(code) && /^select\s+(count|sum|avg|min|max)\b/.test(code) && !/\bwhere\b/.test(code)) {
      found.push({ sql, why: 'This reads the whole table:' });
    }
  }
  return found;
}

/** Whether running the SQL again only reads (as far as its text tells). */
export function isReadOnlySql(text: string): boolean {
  const statements = splitStatements(text);
  return (
    statements.length > 0 &&
    statements.every(({ sql }) => {
      const code = maskSql(sql).toLowerCase().trim();
      return (
        /^\(*\s*(select|table|values|show|with)\b/.test(code) &&
        !/\b(insert|update|delete|merge)\s+(into|only|from|\S+\s+(as\s+\S+\s+)?set)\b|\binto\b/.test(
          code.replace(/\bfor\s+(no\s+key\s+)?update\b/g, ''),
        )
      );
    })
  );
}

/** Where in `sql` the server's error position (1-based, counted in characters) points. */
export function errorRange(sql: string, position: number): { from: number; to: number } | null {
  if (!sql || position < 1) return null;
  let from = Array.from(sql).slice(0, position - 1).join('').length;
  if (from >= sql.length) {
    // An unexpected end: mark the last word.
    const last = /\S+\s*$/.exec(sql);
    from = last ? last.index : 0;
  }
  const token = /^(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|[\p{L}\p{N}_$]+)/u.exec(sql.slice(from))?.[0];
  return { from, to: from + (token?.length ?? 1) };
}

/** Line and column (from 1) of the server's error in the whole text, or null once that text has changed. */
export function errorPlace(
  doc: string,
  run: { sql: string; from: number },
  position: number,
): { line: number; col: number } | null {
  if (doc.slice(run.from, run.from + run.sql.length) !== run.sql) return null;
  const range = errorRange(run.sql, position);
  if (!range) return null;
  const before = doc.slice(0, run.from + range.from);
  return { line: before.split('\n').length, col: before.length - before.lastIndexOf('\n') };
}
