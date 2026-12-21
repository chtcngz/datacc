interface SqlToken {
  kind: 'word' | 'string' | 'ident' | 'comment' | 'dollar' | 'punct' | 'ws' | 'other';
  value: string;
}

const UPPER_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'OUTER',
  'CROSS',
  'JOIN',
  'ON',
  'AND',
  'OR',
  'NOT',
  'NULL',
  'IS',
  'IN',
  'EXISTS',
  'BETWEEN',
  'LIKE',
  'ILIKE',
  'GROUP',
  'BY',
  'HAVING',
  'ORDER',
  'ASC',
  'DESC',
  'NULLS',
  'FIRST',
  'LAST',
  'LIMIT',
  'OFFSET',
  'UNION',
  'ALL',
  'DISTINCT',
  'VALUES',
  'SET',
  'INSERT',
  'INTO',
  'UPDATE',
  'DELETE',
  'RETURNING',
  'WITH',
  'AS',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'TRUE',
  'FALSE',
  'DEFAULT',
  'CONFLICT',
  'DO',
  'NOTHING',
  'USING',
  'LATERAL',
]);

function tokenizeSQL(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    // Whitespace
    if (/\s/.test(ch)) {
      const start = i;
      while (i < len && /\s/.test(sql[i])) i++;
      tokens.push({ kind: 'ws', value: sql.slice(start, i) });
      continue;
    }

    // Line comment -- ...\n
    if (ch === '-' && next === '-') {
      const start = i;
      i += 2;
      while (i < len && sql[i] !== '\n') i++;
      tokens.push({ kind: 'comment', value: sql.slice(start, i) });
      continue;
    }

    // Block comment /* ... */ (supports PG nesting)
    if (ch === '/' && next === '*') {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      tokens.push({ kind: 'comment', value: sql.slice(start, i) });
      continue;
    }

    // Single-quoted string literal '...' ('' escape)
    if (ch === "'") {
      const start = i;
      i++;
      while (i < len) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      tokens.push({ kind: 'string', value: sql.slice(start, i) });
      continue;
    }

    // Double-quoted identifier "..." ("" escape)
    if (ch === '"') {
      const start = i;
      i++;
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      tokens.push({ kind: 'ident', value: sql.slice(start, i) });
      continue;
    }

    // Dollar-quoted string $$...$$ or $tag$...$tag$
    if (ch === '$') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const start = i;
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        i = closeIdx === -1 ? len : closeIdx + tag.length;
        tokens.push({ kind: 'dollar', value: sql.slice(start, i) });
        continue;
      }
    }

    // Identifier / keyword word
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(sql[i])) i++;
      tokens.push({ kind: 'word', value: sql.slice(start, i) });
      continue;
    }

    // Punctuation
    if (ch === '(' || ch === ')' || ch === ',' || ch === ';') {
      tokens.push({ kind: 'punct', value: ch });
      i++;
      continue;
    }

    // Other symbols/numbers
    tokens.push({ kind: 'other', value: ch });
    i++;
  }

  return tokens;
}

const SINGLE_CLAUSE_BREAKS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'VALUES',
  'SET',
  'UPDATE',
  'RETURNING',
  'WITH',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'CROSS',
]);

const CONDITION_BREAKS = new Set(['AND', 'OR', 'ON']);

/**
 * Lightweight, lossless PostgreSQL formatter that preserves string literals, quoted identifiers,
 * line/nested block comments, and dollar-quoted blocks verbatim while uppercasing core keywords
 * and placing major clauses on clean indented lines.
 */
export function formatSQL(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return input;

  const rawTokens = tokenizeSQL(trimmed);
  const tokens: SqlToken[] = [];
  for (const tok of rawTokens) {
    if (tok.kind === 'ws') continue;
    tokens.push(tok);
  }
  if (tokens.length === 0) return input;

  const upperAt = (idx: number): string => {
    const t = tokens[idx];
    return t && t.kind === 'word' ? t.value.toUpperCase() : '';
  };

  let out = '';
  let parenDepth = 0;
  let inSelectList = false;
  let betweenPending = false;
  let atLineStart = true;

  const newline = (indentLevel = parenDepth) => {
    out = out.trimEnd();
    out += '\n' + '  '.repeat(Math.max(0, indentLevel));
    atLineStart = true;
  };

  const appendSpace = () => {
    if (!atLineStart && out.length > 0 && !out.endsWith(' ') && !out.endsWith('(') && !out.endsWith('\n')) {
      out += ' ';
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const upper = tok.kind === 'word' ? tok.value.toUpperCase() : '';
    const nextUpper = upperAt(i + 1);

    if (tok.kind === 'comment') {
      if (tok.value.startsWith('--')) {
        if (!atLineStart) appendSpace();
        out += tok.value;
        newline(parenDepth);
      } else {
        appendSpace();
        out += tok.value;
        atLineStart = false;
      }
      continue;
    }

    if (tok.kind === 'punct') {
      if (tok.value === '(') {
        appendSpace();
        out += '(';
        parenDepth++;
        atLineStart = false;
      } else if (tok.value === ')') {
        parenDepth = Math.max(0, parenDepth - 1);
        out = out.trimEnd();
        out += ')';
        atLineStart = false;
      } else if (tok.value === ',') {
        out = out.trimEnd();
        out += ',';
        if (inSelectList && parenDepth === 0) {
          newline(1);
        } else {
          out += ' ';
          atLineStart = false;
        }
      } else if (tok.value === ';') {
        out = out.trimEnd();
        out += ';';
        inSelectList = false;
        betweenPending = false;
        if (i + 1 < tokens.length) {
          out += '\n\n';
          atLineStart = true;
        }
      }
      continue;
    }

    // Two-word clause starters
    if (tok.kind === 'word' && parenDepth === 0) {
      const isGroupBy = upper === 'GROUP' && nextUpper === 'BY';
      const isOrderBy = upper === 'ORDER' && nextUpper === 'BY';
      const isInsertInto = upper === 'INSERT' && nextUpper === 'INTO';
      const isDeleteFrom = upper === 'DELETE' && nextUpper === 'FROM';
      const isJoinLead =
        (upper === 'INNER' || upper === 'LEFT' || upper === 'RIGHT' || upper === 'FULL' || upper === 'CROSS') &&
        (nextUpper === 'JOIN' || nextUpper === 'OUTER');

      if (isGroupBy || isOrderBy || isInsertInto || isDeleteFrom) {
        if (out.length > 0 && !atLineStart) newline(0);
        out += `${upper} ${nextUpper}`;
        atLineStart = false;
        inSelectList = false;
        i++;
        continue;
      }

      if (isJoinLead) {
        if (out.length > 0 && !atLineStart) newline(0);
        out += upper;
        atLineStart = false;
        inSelectList = false;
        continue;
      }

      if (upper === 'OUTER' && (upperAt(i - 1) === 'LEFT' || upperAt(i - 1) === 'RIGHT' || upperAt(i - 1) === 'FULL')) {
        appendSpace();
        out += 'OUTER';
        atLineStart = false;
        continue;
      }

      if (upper === 'JOIN') {
        const prevU = upperAt(i - 1);
        const alreadyStarted =
          prevU === 'INNER' || prevU === 'LEFT' || prevU === 'RIGHT' || prevU === 'FULL' || prevU === 'CROSS' || prevU === 'OUTER';
        if (!alreadyStarted && out.length > 0 && !atLineStart) newline(0);
        else appendSpace();
        out += 'JOIN';
        atLineStart = false;
        inSelectList = false;
        continue;
      }

      if (upper === 'SELECT') {
        if (out.length > 0 && !atLineStart) newline(0);
        out += 'SELECT';
        inSelectList = true;
        atLineStart = false;
        continue;
      }

      if (SINGLE_CLAUSE_BREAKS.has(upper)) {
        if (upper === 'FROM' && prev?.kind === 'word' && upperAt(i - 1) === 'DELETE') {
          appendSpace();
          out += 'FROM';
        } else {
          if (out.length > 0 && !atLineStart) newline(0);
          out += upper;
        }
        inSelectList = false;
        betweenPending = false;
        atLineStart = false;
        continue;
      }

      if (upper === 'BETWEEN') {
        betweenPending = true;
      }

      if (CONDITION_BREAKS.has(upper)) {
        if (upper === 'AND' && betweenPending) {
          betweenPending = false;
          appendSpace();
          out += 'AND';
        } else {
          newline(1);
          out += upper;
        }
        atLineStart = false;
        continue;
      }
    }

    const formatted =
      tok.kind === 'word' && UPPER_KEYWORDS.has(upper) ? upper : tok.value;

    // Preserve tight spacing around dots, colons (:: casts), brackets, and unary signs
    const noSpaceBefore =
      prev?.kind === 'other' &&
      (prev.value === '.' || prev.value === ':' || prev.value === '[');
    const tightThis =
      tok.kind === 'other' &&
      (tok.value === '.' || tok.value === ':' || tok.value === ']' || tok.value === '[');

    if (!noSpaceBefore && !tightThis) {
      // Also avoid space between two adjacent ':' (PostgreSQL :: type cast)
      // and between adjacent operator characters like !=, <=, >=, <>, ||, ->, ->>
      const adjacentOp =
        prev?.kind === 'other' &&
        tok.kind === 'other' &&
        /[=:<>!|\-+*/]/.test(prev.value) &&
        /[=:<>!|\-+*/]/.test(tok.value);
      const numDot =
        (prev?.kind === 'other' && /\d/.test(prev.value) && tok.kind === 'other' && /\d/.test(tok.value));
      if (!adjacentOp && !numDot) {
        appendSpace();
      }
    }

    out += formatted;
    atLineStart = false;
  }

  return out.trim();
}
