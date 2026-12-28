/** A list of names from a server: Kafka's topics, NATS' streams. */
export interface NameList<T> {
  names: T[];
  loading: boolean;
  error: string | null;
}

const FRESH_MS = 30_000;

/** Keeps a list for a while, so that opening the search again and again asks the server once. */
export class NameListCache<T> {
  private list: NameList<T> = { names: [], loading: false, error: null };
  private connection: unknown = null;
  private readAt = -Infinity;
  /** The reading in hand: whoever asks meanwhile waits for the same one. */
  private reading: Promise<T[]> | null = null;
  private readonly read: () => Promise<T[]>;

  constructor(read: () => Promise<T[]>) {
    this.read = read;
  }

  /**
   * Shows what is known, and reads it again where it is old or was of another connection.
   * An older list stays in view meanwhile.
   */
  async get(connection: unknown, show: (list: NameList<T>) => void, now: () => number = Date.now): Promise<void> {
    if (connection !== this.connection) {
      this.connection = connection;
      this.list = { names: [], loading: false, error: null };
      this.readAt = -Infinity;
      this.reading = null;
    }
    if (now() - this.readAt < FRESH_MS) {
      show(this.list);
      return;
    }
    show({ ...this.list, loading: true, error: null });
    const reading = (this.reading ??= this.read());
    let next: NameList<T>;
    let ok = true;
    try {
      next = { names: await reading, loading: false, error: null };
    } catch (err) {
      ok = false;
      next = { names: this.list.names, loading: false, error: err instanceof Error ? err.message : 'No answer.' };
    }
    if (connection !== this.connection) return;
    if (this.reading === reading) this.reading = null;
    this.list = next;
    if (ok) this.readAt = now();
    show(next);
  }
}
