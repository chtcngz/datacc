export interface StatementSpan {
  sql: string;
  from: number;
  to: number;
}

/**
 * Splits PostgreSQL SQL text into semicolon-delimited statements while ignoring
 * semicolons inside single-quoted strings, double-quoted identifiers, line comments (--),
 * nested block comments (/* ... *\/), and dollar-quoted strings ($$...$$ / $tag$...$tag$).
 */
export function splitStatements(text: string): StatementSpan[] {
  const spans: StatementSpan[] = [];
  const len = text.length;
  let stmtStart = 0;
  let i = 0;

  const pushSpan = (end: number) => {
    const raw = text.slice(stmtStart, end);
    if (raw.trim().length > 0) {
      const leadTrim = raw.length - raw.trimStart().length;
      const trailTrim = raw.length - raw.trimEnd().length;
      spans.push({
        sql: raw.trim(),
        from: stmtStart + leadTrim,
        to: end - trailTrim,
      });
    }
  };

  while (i < len) {
    const ch = text[i];
    const next = i + 1 < len ? text[i + 1] : '';

    // Line comment: -- ...\n
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && text[i] !== '\n') i++;
      continue;
    }

    // Block comment (PostgreSQL supports nesting): /* ... */
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (text[i] === '*' && text[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }

    // Single-quoted string literal: '...' ('' escape)
    if (ch === "'") {
      i++;
      while (i < len) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Double-quoted identifier: "..." ("" escape)
    if (ch === '"') {
      i++;
      while (i < len) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Dollar-quoted string: $tag$...$tag$
    if (ch === '$') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        i += tag.length;
        const closeIdx = text.indexOf(tag, i);
        if (closeIdx === -1) {
          i = len;
        } else {
          i = closeIdx + tag.length;
        }
        continue;
      }
    }

    if (ch === ';') {
      pushSpan(i);
      i++;
      stmtStart = i;
      continue;
    }

    i++;
  }

  pushSpan(len);
  return spans;
}

/**
 * Returns the SQL to execute for Ctrl+Enter / Cmd+Enter:
 * - If selection is non-empty, returns the selected text.
 * - Otherwise, returns the single statement containing (or immediately preceding) the cursor.
 */
export function extractActiveStatement(
  docText: string,
  selFrom: number,
  selTo: number,
): string {
  if (selTo > selFrom) {
    return docText.slice(selFrom, selTo).trim();
  }
  const statements = splitStatements(docText);
  if (statements.length === 0) {
    return '';
  }
  // Exact match (cursor inside or on boundary of statement).
  for (const s of statements) {
    if (selFrom >= s.from && selFrom <= s.to) {
      return s.sql;
    }
  }
  // Cursor right after trailing semicolon or whitespace -> pick nearest previous statement.
  let chosen = statements[0];
  for (const s of statements) {
    if (s.to <= selFrom) {
      chosen = s;
    } else {
      break;
    }
  }
  return chosen.sql;
}
