import { useEffect, useRef, useState } from 'react';
import { ApiError, fetchRedisMemory } from '../api';
import { byBytes, estimateFactor, formatBytes, MemoryTally } from '../memoryTally';
import type { RedisServerMemory } from '../types';

/** After this many keys the analysis stops and shows an estimate. */
const KEYS_AT_ONCE = 50_000;
const ROWS = 500;

interface RedisMemoryProps {
  db: number;
  onOpenKey: (key: string) => void;
  onAuthError: () => void;
}

interface Progress {
  pattern: string;
  cursor: string;
  dbSize: number;
  done: boolean;
  server: RedisServerMemory | null;
}

const VIEWS = [
  { id: 'patterns', label: 'Key patterns' },
  { id: 'keys', label: 'Largest keys' },
  { id: 'types', label: 'Types' },
] as const;

/** What the keys of the database take, by kind of key. */
export function RedisMemory({ db, onOpenKey, onAuthError }: RedisMemoryProps) {
  const [pattern, setPattern] = useState('*');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<(typeof VIEWS)[number]['id']>('patterns');
  const tally = useRef(new MemoryTally());
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const analyze = async (from: Progress | null) => {
    const ctl = new AbortController();
    abort.current = ctl;
    if (!from) tally.current = new MemoryTally();
    let at: Progress = from ?? { pattern: pattern.trim() || '*', cursor: '0', dbSize: 0, done: false, server: null };
    const stopAt = tally.current.scanned + KEYS_AT_ONCE;
    setProgress(at);
    setRunning(true);
    setError(null);
    let shown = 0;
    try {
      while (!at.done && tally.current.scanned < stopAt) {
        const page = await fetchRedisMemory(at.pattern, at.cursor, ctl.signal);
        tally.current.add(page.keys, page.scanned);
        at = { ...at, cursor: page.cursor, dbSize: page.dbSize, done: page.cursor === '0', server: page.server ?? at.server };
        if (performance.now() - shown > 250) {
          shown = performance.now();
          setProgress(at);
        }
      }
    } catch (err) {
      if (ctl.signal.aborted) {
        // Stopped by the user: what was read stays.
      } else if (err instanceof ApiError && err.status === 401) onAuthError();
      else setError(err instanceof Error ? err.message : 'The memory usage could not be read.');
    } finally {
      setProgress(at);
      setRunning(false);
    }
  };

  const t = tally.current;
  const all = progress?.pattern === '*';
  const factor = progress && all ? estimateFactor(t, progress.dbSize, progress.done) : 1;
  const about = factor > 1 ? '≈ ' : '';
  const share = (bytes: number) => (t.bytes ? (100 * bytes) / t.bytes : 0);
  const server = progress?.server;
  const groups = view === 'types' ? byBytes(t.types) : view === 'patterns' ? byBytes(t.patterns) : [];

  return (
    <>
      <form
        className="redis-server-tools"
        onSubmit={(e) => {
          e.preventDefault();
          if (!running) void analyze(null);
        }}
      >
        <span className="db-context-chip">db{db}</span>
        <input
          type="text"
          className="input status-mono"
          style={{ flex: 1, minWidth: 80 }}
          aria-label="Keys to analyze"
          title="Which keys to look at, for example user:*"
          value={pattern}
          disabled={running}
          onChange={(e) => setPattern(e.target.value)}
        />
        {running ? (
          <button type="button" className="btn redis-server-btn" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        ) : (
          <>
            {progress && !progress.done && (
              <button type="button" className="btn redis-server-btn" onClick={() => void analyze(progress)}>
                Continue
              </button>
            )}
            <button type="submit" className="btn btn-primary redis-server-btn">
              {progress ? 'Start over' : 'Analyze'}
            </button>
          </>
        )}
      </form>
      {error && <div className="inline-banner error">{error}</div>}

      {!progress ? (
        <div className="redis-info-body">
          <div className="results-empty" style={{ textAlign: 'center' }}>
            <span>Shows which keys take the memory.</span>
            <span style={{ maxWidth: 520, fontSize: 12 }}>
              It goes through the keys in small steps with pauses, longer ones when Redis is busy, and stops after{' '}
              {KEYS_AT_ONCE.toLocaleString()} keys with an estimate for the rest.
            </span>
          </div>
        </div>
      ) : (
        <>
          {server && (
            <div className="redis-memory-stats">
              <Stat label="Used" value={formatBytes(server.used)} />
              <Stat label="Peak" value={formatBytes(server.peak)} />
              <Stat label="Limit" value={server.max ? `${formatBytes(server.max)} (${Math.round((100 * server.used) / server.max)}% used)` : 'none'} />
              <Stat label="When full" value={server.policy} />
              <Stat label="Fragmentation" value={server.fragmentation.toFixed(2)} />
            </div>
          )}
          <div className="redis-info-tabs" role="tablist">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-selected={view === v.id}
                className={`redis-info-tab${view === v.id ? ' active' : ''}`}
                onClick={() => setView(v.id)}
              >
                {v.label}
              </button>
            ))}
          </div>
          <div className="redis-info-body">
            <table className="redis-kv-table dg-redis-table">
              {view === 'keys' ? (
                <>
                  <thead>
                    <tr>
                      <th style={{ width: 100 }}>Memory</th>
                      <th style={{ width: 80 }}>Type</th>
                      <th>Key</th>
                      <th style={{ width: 110 }}>Expires in</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.largest.map((k) => (
                      <tr key={k.key}>
                        <td className="status-mono">{formatBytes(k.bytes)}</td>
                        <td>
                          <span className={`redis-type-badge redis-t-${k.type}`}>{k.type.toUpperCase()}</span>
                        </td>
                        <td className="status-mono">
                          <button type="button" className="redis-key-link" onClick={() => onOpenKey(k.key)} title="Open the key">
                            {k.key}
                          </button>
                        </td>
                        <td className="status-mono">{k.ttl < 0 ? 'never' : `${k.ttl.toLocaleString()} s`}</td>
                      </tr>
                    ))}
                  </tbody>
                </>
              ) : (
                <>
                  <thead>
                    <tr>
                      <th style={{ width: 110 }}>Memory</th>
                      <th style={{ width: 130 }}>Share</th>
                      <th>{view === 'types' ? 'Type' : 'Keys like'}</th>
                      <th style={{ width: 100 }}>Keys</th>
                      <th style={{ width: 90 }}>Average</th>
                      <th style={{ width: 90 }}>Largest</th>
                      <th style={{ width: 100 }}>Never expire</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.slice(0, ROWS).map((g) => (
                      <tr key={g.name}>
                        <td className="status-mono">{about}{formatBytes(g.bytes * factor)}</td>
                        <td>
                          <div className="redis-memory-share">
                            <div><span style={{ width: `${share(g.bytes)}%` }} /></div>
                            {share(g.bytes).toFixed(share(g.bytes) < 10 ? 1 : 0)}%
                          </div>
                        </td>
                        <td className="status-mono">{g.name}</td>
                        <td className="status-mono">{about}{Math.round(g.keys * factor).toLocaleString()}</td>
                        <td className="status-mono">{formatBytes(g.bytes / g.keys)}</td>
                        <td className="status-mono">{formatBytes(g.largest)}</td>
                        <td className="status-mono">{Math.round((100 * g.persistent) / g.keys)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </>
              )}
            </table>
            {t.keys === 0 && !running && <div className="lf-empty">No keys.</div>}
          </div>
          <div className="redis-server-foot">
            {running && 'Reading… '}
            {all
              ? `${t.keys.toLocaleString()} of ${progress.dbSize.toLocaleString()} keys read, ${formatBytes(t.bytes)}`
              : `${t.keys.toLocaleString()} matching keys, ${formatBytes(t.bytes)}${progress.done ? '' : `, in about ${Math.min(100, Math.round((100 * t.scanned) / Math.max(1, progress.dbSize)))}% of the database`}`}
            {factor > 1 && ` · the sums are estimates for all keys (${formatBytes(t.bytes * factor)})`}
            {groups.length > ROWS && ` · the ${ROWS} largest of ${groups.length} rows`}
          </div>
        </>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="redis-stat-card">
      <div className="redis-memory-label">{label}</div>
      <div className="redis-stat-value status-mono">{value}</div>
    </div>
  );
}
