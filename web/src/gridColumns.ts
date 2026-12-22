/**
 * The columns as the grid shows them, left to right: the pinned ones, then the rest. `order` is
 * where the user dragged them; null or one that no longer fits means the result's own order.
 */
export function arrangeColumns(count: number, order: number[] | null, pinned: ReadonlySet<number>): number[] {
  const fits = order?.length === count && new Set(order).size === count && order.every((c) => c >= 0 && c < count);
  const base = fits ? order : Array.from({ length: count }, (_, i) => i);
  return [...base.filter((c) => pinned.has(c)), ...base.filter((c) => !pinned.has(c))];
}

/** Puts a column before or after another one. */
export function moveColumn(arranged: number[], moved: number, target: number, after: boolean): number[] {
  if (moved === target) return arranged;
  const rest = arranged.filter((c) => c !== moved);
  const at = rest.indexOf(target) + (after ? 1 : 0);
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

/** A column to draw, by its place from the left, or the empty space of columns that are out of sight. */
export type ColumnPart = { kind: 'column'; at: number } | { kind: 'gap'; before: number; width: number };

/**
 * What a row of a wide result has to draw. Every row draws the same parts, so the columns that are in
 * sight stay in line, and the table is as wide as if all of them were there.
 */
export function columnParts(widths: number[], shown: Iterable<number>): ColumnPart[] {
  const parts: ColumnPart[] = [];
  let next = 0;
  const skipTo = (at: number) => {
    let width = 0;
    for (let i = next; i < at; i++) width += widths[i];
    if (at > next) parts.push({ kind: 'gap', before: at, width });
  };
  for (const at of [...new Set(shown)].filter((i) => i >= 0 && i < widths.length).sort((a, b) => a - b)) {
    skipTo(at);
    parts.push({ kind: 'column', at });
    next = at + 1;
  }
  skipTo(widths.length);
  return parts;
}
