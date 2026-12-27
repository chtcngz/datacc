import type { syntaxTree } from '@codemirror/language';
import { RESERVED } from './tableSql.ts';

type Tree = ReturnType<typeof syntaxTree>;

const BEFORE = new Set('( , . select distinct where and or not by set on using having when then else returning only join from into update'.split(' '));
const AFTER = new Set(', ) ; . from where and or not is in like ilike between asc desc nulls order group limit offset union returning as then else end collate set values'.split(' '));

interface Token {
  kind: string;
  from: number;
  to: number;
  text: string;
}

/**
 * The names in SQL that the editor takes for keywords or types: a column may be called name, type or
 * date. Only their place tells, so a word counts as a name where a name can stand and nothing follows
 * that would make it part of a clause.
 */
export function sqlNames(tree: Tree, read: (from: number, to: number) => string, from: number, to: number): { from: number; to: number }[] {
  const tokens: Token[] = [];
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.node.firstChild || /Comment$/.test(node.name)) return;
      // A long text or comment is not looked into.
      const text = node.to - node.from > 64 ? '' : read(node.from, node.to).toLowerCase();
      tokens.push({ kind: node.name, from: node.from, to: node.to, text });
    },
  });
  const isOperator = (t: Token | undefined) => t?.kind === 'Operator';
  return tokens.filter((t, i) => {
    if (t.kind !== 'Keyword' && t.kind !== 'Type' && t.kind !== 'Builtin') return false;
    if (RESERVED.has(t.text)) return false;
    const before = tokens[i - 1];
    const after = tokens[i + 1];
    if (!before || !(BEFORE.has(before.text) || isOperator(before))) return false;
    // "name text" is a column of a new table; "date '2026-01-01'" is a value.
    return !after || AFTER.has(after.text) || isOperator(after) || (after.kind === 'Type' && t.kind !== 'Type') || after.text === ':';
  });
}
