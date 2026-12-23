import type { RedisPubSubBatch, RedisPubSubMessage } from './types';

/** Splits what was typed into channels and patterns. A name with * ? or [ is a pattern. */
export function parseChannels(text: string): { channels: string[]; patterns: string[] } {
  const names = [...new Set(text.split(/[\s,]+/).filter(Boolean))];
  return { channels: names.filter((n) => !/[*?[]/.test(n)), patterns: names.filter((n) => /[*?[]/.test(n)) };
}

/** Reads server-sent events that come in pieces, and returns the data of the complete ones. */
export function eventReader(): (piece: string) => string[] {
  let rest = '';
  return (piece) => {
    const events = (rest + piece).split('\n\n');
    rest = events.pop() ?? '';
    return events.filter((e) => e.startsWith('data: ')).map((e) => e.slice(6));
  };
}

export interface ShownMessage extends RedisPubSubMessage {
  id: number;
}

export interface MessageLog {
  /** All that arrived, with those that are not kept. */
  received: number;
  dropped: number;
  shown: ShownMessage[];
}

export const EMPTY_LOG: MessageLog = { received: 0, dropped: 0, shown: [] };
export const MAX_SHOWN = 1000;

/** Adds a batch, and keeps only the newest messages. */
export function addBatch(log: MessageLog, batch: RedisPubSubBatch): MessageLog {
  const dropped = batch.dropped ?? 0;
  if (batch.messages.length === 0 && dropped === 0) return log;
  const added = batch.messages.map((m, i) => ({ ...m, id: log.received + i }));
  return {
    received: log.received + added.length + dropped,
    dropped: log.dropped + dropped,
    shown: [...log.shown, ...added].slice(-MAX_SHOWN),
  };
}

/** The messages whose channel or text contains the text. */
export function filterMessages(shown: ShownMessage[], text: string): ShownMessage[] {
  const needle = text.trim().toLowerCase();
  return needle ? shown.filter((m) => m.channel.toLowerCase().includes(needle) || m.message.toLowerCase().includes(needle)) : shown;
}
