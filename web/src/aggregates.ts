export interface Aggregates {
  /** Values that are not NULL. */
  count: number;
  distinct: number;
  /** Set only if every value is a number. */
  numbers: { sum: string; avg: string; min: string; max: string } | null;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;
const AVG_DIGITS = 6;

function fromScaled(value: bigint, scale: number): string {
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0');
  const fraction = scale > 0 ? digits.slice(-scale).replace(/0+$/, '') : '';
  const whole = scale > 0 ? digits.slice(0, -scale) : digits;
  const sign = value < 0n ? '-' : '';
  return `${sign}${whole}${fraction && `.${fraction}`}`;
}

/** Adds up decimals exactly; int8 and numeric do not fit a JavaScript number. */
function exact(texts: string[]): Aggregates['numbers'] {
  const parts = texts.map((t) => DECIMAL.exec(t));
  if (parts.some((p) => !p)) return null;
  const scale = parts.reduce((max, p) => Math.max(max, p![3]?.length ?? 0), 0);
  const values = parts.map((p) => BigInt(`${p![1]}${p![2]}${(p![3] ?? '').padEnd(scale, '0')}`));
  let [sum, min, max] = [0n, values[0], values[0]];
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const n = BigInt(values.length);
  const up = sum * 10n ** BigInt(AVG_DIGITS);
  const avg = (up + (sum < 0n ? -n : n) / 2n) / n;
  return {
    sum: fromScaled(sum, scale),
    avg: fromScaled(avg, scale + AVG_DIGITS),
    min: fromScaled(min, scale),
    max: fromScaled(max, scale),
  };
}

function floating(texts: string[]): Aggregates['numbers'] {
  const values = texts.map(Number);
  if (values.some((v) => !Number.isFinite(v))) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  const text = (v: number) => String(Number(v.toPrecision(12)));
  return {
    sum: text(sum),
    avg: text(sum / values.length),
    min: String(values.reduce((a, b) => Math.min(a, b))),
    max: String(values.reduce((a, b) => Math.max(a, b))),
  };
}

/** What the status bar tells about the selected values; `numeric` if all come from number columns. */
export function aggregate(values: unknown[], numeric: boolean): Aggregates {
  const texts: string[] = [];
  for (const v of values) {
    if (v === null || v === undefined) continue;
    texts.push(typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  return {
    count: texts.length,
    distinct: new Set(texts).size,
    numbers: numeric && texts.length > 0 ? (exact(texts) ?? floating(texts)) : null,
  };
}
