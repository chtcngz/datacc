import type { RedisKeySummary, RedisKeysResponse } from './types';

/** Typed characters before Redis is asked: one letter fits most keys. */
export const KEY_MIN_CHARS = 2;
/** Enough to choose from. Whoever wants more types more. */
const ENOUGH = 50;
/** Requests in a row, then the search asks whether to look further. Each looks at some hundred thousand keys. */
const REQUESTS = 10;

export interface KeySearchState {
  needle: string;
  keys: RedisKeySummary[];
  searching: boolean;
  /** Keys looked at, about. */
  scanned: number;
  dbSize: number;
  /** There are keys that were not looked at. */
  more: boolean;
  error: string | null;
}

const NOTHING: KeySearchState = { needle: '', keys: [], searching: false, scanned: 0, dbSize: 0, more: false, error: null };

type Find = (text: string, cursor: string, signal: AbortSignal) => Promise<RedisKeysResponse>;

/** Looks for Redis keys while somebody types, with as few requests as can be. */
export class KeySearch {
  private state = NOTHING;
  private cursor = '0';
  private turn: AbortController | null = null;
  private readonly find: Find;
  private readonly changed: (state: KeySearchState) => void;

  constructor(find: Find, changed: (state: KeySearchState) => void) {
    this.find = find;
    this.changed = changed;
  }

  /** What is to be looked for now; what was before is given up. */
  search(text: string): void {
    const needle = text.trim();
    const was = this.state;
    if (needle === was.needle) return;
    this.stop();
    if (needle.length < KEY_MIN_CHARS) {
      this.show(NOTHING);
      return;
    }
    // All keys with "use" in them are known: those with "user" are among them.
    const known = was.needle !== '' && !was.searching && !was.more && !was.error;
    if (known && !needle.includes('*') && !was.needle.includes('*') && needle.toLowerCase().includes(was.needle.toLowerCase())) {
      const low = needle.toLowerCase();
      this.show({ ...was, needle, keys: was.keys.filter((k) => k.key.toLowerCase().includes(low)) });
      return;
    }
    this.cursor = '0';
    void this.run({ ...NOTHING, needle });
  }

  /** Goes on from where the search stopped. */
  further(): void {
    if (this.state.more && !this.state.searching) void this.run({ ...this.state, error: null });
  }

  stop(): void {
    this.turn?.abort();
    this.turn = null;
  }

  private show(state: KeySearchState): void {
    this.state = state;
    this.changed(state);
  }

  private async run(from: KeySearchState): Promise<void> {
    const turn = (this.turn = new AbortController());
    let state: KeySearchState = { ...from, searching: true };
    this.show(state);
    const enough = from.keys.length + ENOUGH;
    try {
      for (let i = 0; state.searching; i++) {
        const res = await this.find(state.needle, this.cursor, turn.signal);
        if (turn !== this.turn) return;
        this.cursor = res.cursor;
        const seen = new Set(state.keys.map((k) => k.key));
        const keys = [...state.keys, ...res.keys.filter((k) => !seen.has(k.key))];
        state = {
          ...state,
          keys,
          scanned: Math.min(state.scanned + res.scanned, res.dbSize),
          dbSize: res.dbSize,
          more: res.hasMore,
          searching: res.hasMore && keys.length < enough && i + 1 < REQUESTS,
        };
        this.show(state);
      }
    } catch (err) {
      if (turn !== this.turn) return;
      this.show({ ...state, searching: false, more: true, error: err instanceof Error ? err.message : 'Redis did not answer.' });
    }
  }
}
