import type { RedisSlowLogEntry } from './types';

/** A duration in microseconds, as short as it can be read. */
export function formatMicros(us: number): string {
  if (us < 1000) return `${us} µs`;
  if (us < 1_000_000) return `${trim(us / 1000)} ms`;
  return `${trim(us / 1_000_000)} s`;
}

function trim(n: number): string {
  return String(Number(n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0)));
}

/** The command as it can be typed in the console. */
export function commandLine(args: string[]): string {
  return args
    .map((a) => (a !== '' && !/[\s"'\\]/.test(a) ? a : `"${a.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`))
    .join(' ');
}

export type SlowLogSort = 'time' | 'duration';

/** The entries that contain the text, newest or slowest first. */
export function slowLogRows(entries: RedisSlowLogEntry[], text: string, sort: SlowLogSort): RedisSlowLogEntry[] {
  const needle = text.trim().toLowerCase();
  return entries
    .filter((e) => !needle || `${commandLine(e.args)} ${e.client ?? ''} ${e.clientName ?? ''}`.toLowerCase().includes(needle))
    .sort((a, b) => (sort === 'duration' ? b.durationUs - a.durationUs : 0) || b.id - a.id);
}

/** Reads a threshold in milliseconds and returns microseconds, or null if it is not one. Empty turns the log off. */
export function parseThreshold(text: string): number | null {
  const t = text.trim();
  if (t === '') return -1;
  if (!/^\d+([.,]\d+)?$/.test(t)) return null;
  const us = Math.round(Number(t.replace(',', '.')) * 1000);
  return us <= 3_600_000_000 ? us : null;
}
