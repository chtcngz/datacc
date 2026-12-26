export interface ResultLine {
  /** What stands before the value, as "2) ". */
  before: string;
  /** The value where it is JSON, without the quotes around it. */
  json: string | null;
  rest: string;
}

/** The lines of a command's result as the server formats it: a text is in quotes, with its own ones escaped. */
export function resultLines(text: string): ResultLine[] {
  return text.split('\n').map((line) => {
    const m = /^((?:\s*\d+\) )*)("[{[].*[}\]]")$/.exec(line);
    if (m) {
      try {
        // Go writes some characters as \x00, \a or \v, which JSON does not know: those stay as they are.
        const value: unknown = JSON.parse(m[2]);
        if (typeof value === 'string') {
          JSON.parse(value);
          return { before: m[1], json: value, rest: '' };
        }
      } catch {
        // no JSON
      }
    }
    return { before: '', json: null, rest: line };
  });
}
