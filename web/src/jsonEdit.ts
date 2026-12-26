/** The length and the kind of the JSON token at a place of a line, for the editor's colors. */
export function jsonToken(line: string, at: number): [number, string | null] {
  const rest = line.slice(at);
  const space = /^\s+/.exec(rest);
  if (space) return [space[0].length, null];
  const text = /^"(?:[^"\\]|\\.)*(?:"|\\?$)/.exec(rest);
  if (text) return [text[0].length, /^\s*:/.test(rest.slice(text[0].length)) ? 'propertyName' : 'string'];
  const number = /^-?\d[\d.eE+-]*/.exec(rest);
  if (number) return [number[0].length, 'number'];
  const word = /^[A-Za-z]+/.exec(rest);
  if (word) return [word[0].length, /^(?:true|false|null)$/.test(word[0]) ? 'keyword' : null];
  return [1, null];
}

/** A part longer than this does not fold: each line in view looks for its end. */
const FOLD_LIMIT = 200_000;

/** What folds at the line that starts at from: the inside of the last bracket opened and not closed in it. */
export function jsonFold(text: string, from: number): { from: number; to: number } | null {
  let end = text.indexOf('\n', from);
  if (end < 0) end = text.length;
  const open: number[] = [];
  let quoted = false;
  for (let i = from; i < end; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') open.push(i);
    else if (c === '}' || c === ']') open.pop();
  }
  const start = open.pop();
  if (start === undefined) return null;
  let depth = 0;
  quoted = false;
  for (let i = start; i < Math.min(text.length, start + FOLD_LIMIT); i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"' || c === '\n') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) return { from: start + 1, to: i };
  }
  return null;
}
