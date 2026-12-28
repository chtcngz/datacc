import type { RedisMonitorBatch, RedisMonitorCommand } from './types';

export interface ShownCommand extends RedisMonitorCommand {
  id: number;
}

export interface CommandLog {
  /** All that Redis ran, with those that are not kept. */
  seen: number;
  dropped: number;
  shown: ShownCommand[];
  /** How often each command came. */
  counts: Record<string, number>;
}

export const EMPTY_COMMANDS: CommandLog = { seen: 0, dropped: 0, shown: [], counts: {} };
export const MAX_COMMANDS = 1000;

/** Whether a command contains the text: in its name, arguments, client, or database (as db0). */
export function matches(c: RedisMonitorCommand, text: string): boolean {
  const needle = text.trim().toLowerCase();
  return needle === '' || `db${c.db} ${c.client} ${c.name} ${c.args}`.toLowerCase().includes(needle);
}

/** Adds a batch, and keeps only the newest commands. With a filter only those that match take a place, so
 * that a rare one is not pushed out by the others. */
export function addCommands(log: CommandLog, batch: RedisMonitorBatch, filter: string): CommandLog {
  const dropped = batch.dropped ?? 0;
  if (batch.commands.length === 0 && dropped === 0) return log;
  const counts = { ...log.counts };
  for (const c of batch.commands) counts[c.name] = (counts[c.name] ?? 0) + 1;
  const added = batch.commands.map((c, i) => ({ ...c, id: log.seen + i })).filter((c) => matches(c, filter));
  return {
    seen: log.seen + batch.commands.length + dropped,
    dropped: log.dropped + dropped,
    shown: added.length > 0 ? [...log.shown, ...added].slice(-MAX_COMMANDS) : log.shown,
    counts,
  };
}

/** The commands that came most, the most frequent first. */
export function topCommands(counts: Record<string, number>, n: number): Array<[string, number]> {
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
}

/** Time of day with milliseconds: many commands come within a second. */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}
