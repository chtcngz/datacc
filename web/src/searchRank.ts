/** How well a name fits what is typed; 0 if it does not. Letters may be skipped, as in "ordit" for order_items. */
export function matchScore(needle: string, name: string): number {
  const n = needle.trim().toLowerCase();
  if (!n) return 1;
  const h = name.toLowerCase();
  if (h === n) return 100;
  if (h.startsWith(n)) return 80;
  const at = h.indexOf(n);
  if (at > 0) return /[^\p{L}\p{N}]/u.test(h[at - 1]) ? 60 : 40;
  let from = 0;
  for (const ch of n) {
    if (/\s/.test(ch)) continue;
    from = h.indexOf(ch, from) + 1;
    if (from === 0) return 0;
  }
  return 10;
}

/**
 * The items that fit, best first; equal ones keep their order.
 * Of names that begin alike, or contain it alike, those of a lower `orderOf` (tables before columns) come first.
 */
export function rank<T>(
  items: T[],
  needle: string,
  nameOf: (item: T) => string,
  limit: number,
  orderOf: (item: T) => number = () => 0,
): T[] {
  return items
    .map((item, i) => ({ item, i, score: matchScore(needle, nameOf(item)) }))
    .filter((x) => x.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        orderOf(a.item) - orderOf(b.item) ||
        (needle.trim() ? nameOf(a.item).length - nameOf(b.item).length : 0) ||
        a.i - b.i,
    )
    .slice(0, limit)
    .map((x) => x.item);
}

const DOUBLE_TAP_MS = 400;

/** Tells a double Shift from Shift held for a capital letter or a click. */
export class DoubleShift {
  private last = 0;
  private alone = false;

  /** True when this press can be the second tap. */
  down(key: string, repeat: boolean, now: number): boolean {
    this.alone = key === 'Shift' && !repeat;
    if (key !== 'Shift') this.last = 0;
    return this.alone && this.last > 0 && now - this.last < DOUBLE_TAP_MS;
  }

  interrupt(): void {
    this.alone = false;
    this.last = 0;
  }

  /** True when this key-up ends the second tap. */
  up(key: string, now: number): boolean {
    if (key !== 'Shift' || !this.alone) return false;
    this.alone = false;
    const second = now - this.last < DOUBLE_TAP_MS;
    this.last = second ? 0 : now;
    return second;
  }
}
