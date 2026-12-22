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
