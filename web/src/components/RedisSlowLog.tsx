import { useCallback, useEffect, useState } from 'react';
import { ApiError, clearRedisSlowLog, fetchRedisSlowLog, setRedisSlowLogThreshold } from '../api';
import { commandLine, formatMicros, parseThreshold, slowLogRows, type SlowLogSort } from '../slowLog';
import type { RedisSlowLogResponse } from '../types';

/** The commands that the server found slow. */
export function RedisSlowLog({ onAuthError }: { onAuthError: () => void }) {
  const [log, setLog] = useState<RedisSlowLogResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<SlowLogSort>('time');
  const [threshold, setThreshold] = useState<string | null>(null); // while it is edited
  const [confirmClear, setConfirmClear] = useState(false);

  const run = useCallback(
    async (request: () => Promise<RedisSlowLogResponse>) => {
      setBusy(true);
      setError(null);
      try {
        setLog(await request());
        setThreshold(null);
        setConfirmClear(false);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onAuthError();
        else setError(err instanceof Error ? err.message : 'The slow log could not be read.');
      } finally {
        setBusy(false);
      }
    },
    [onAuthError],
  );

  useEffect(() => void run(fetchRedisSlowLog), [run]);

  const rows = slowLogRows(log?.entries ?? [], filter, sort);
  const limit = log?.slowerThanUs ?? null;
  const newThreshold = threshold === null ? null : parseThreshold(threshold);
  const sortHeader = (id: SlowLogSort, label: string, width: number) => (
    <th style={{ width }} aria-sort={sort === id ? 'descending' : 'none'}>
      <button type="button" className="redis-sort-btn" onClick={() => setSort(id)}>
        {label} {sort === id ? '↓' : ''}
      </button>
    </th>
  );

  return (
    <>
      <div className="redis-server-tools">
        <input
          type="text"
          className="input"
          style={{ flex: 1, minWidth: 80 }}
          placeholder="Filter by command or client"
          aria-label="Filter the slow log"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {limit !== null &&
          (threshold === null ? (
            <button
              type="button"
              className="btn redis-server-btn"
              title="Change from which duration on commands are logged"
              onClick={() => setThreshold(limit < 0 ? '' : String(limit / 1000))}
            >
              {limit < 0 ? 'Logging is off' : limit === 0 ? 'Logs every command' : `Logs from ${formatMicros(limit)}`}
            </button>
          ) : (
            <form
              style={{ display: 'flex', alignItems: 'center', gap: 5 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (newThreshold !== null) void run(() => setRedisSlowLogThreshold(newThreshold));
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.nativeEvent.stopImmediatePropagation();
                setThreshold(null);
              }}
            >
              <input
                type="text"
                className="input"
                style={{ width: 74 }}
                placeholder="off"
                aria-label="Log commands from this many milliseconds on"
                title="Empty turns the log off. It holds for the whole server until it restarts."
                aria-invalid={newThreshold === null}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                autoFocus
              />
              <span style={{ fontSize: 11.5 }}>ms</span>
              <button type="submit" className="btn btn-primary redis-server-btn" disabled={busy || newThreshold === null}>
                Set
              </button>
            </form>
          ))}
        <button type="button" className="btn redis-server-btn" disabled={busy} onClick={() => void run(fetchRedisSlowLog)}>
          Refresh
        </button>
        <button
          type="button"
          className={`btn redis-server-btn${confirmClear ? ' btn-danger' : ''}`}
          disabled={busy || !log?.total}
          onClick={() => (confirmClear ? void run(clearRedisSlowLog) : setConfirmClear(true))}
          onBlur={() => setConfirmClear(false)}
          title="Empties the log on the server, for everybody"
        >
          {confirmClear ? 'Clear for everybody?' : 'Clear'}
        </button>
      </div>
      {error && <div className="inline-banner error">{error}</div>}
      <div className="redis-info-body">
        <table className="redis-kv-table dg-redis-table">
          <thead>
            <tr>
              {sortHeader('time', 'When', 178)}
              {sortHeader('duration', 'Duration', 90)}
              <th>Command</th>
              <th style={{ width: 160 }}>Client</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id}>
                <td className="status-mono">{new Date(e.time * 1000).toLocaleString()}</td>
                <td className="status-mono" style={{ color: 'var(--syntax-number)' }}>{formatMicros(e.durationUs)}</td>
                <td className="status-mono redis-slow-command">{commandLine(e.args)}</td>
                <td className="status-mono">{[e.clientName, e.client].filter(Boolean).join(' · ')}</td>
              </tr>
            ))}
            {log && rows.length === 0 && (
              <tr>
                <td colSpan={4} className="lf-empty">
                  {log.entries.length > 0 ? 'No entry matches.' : limit !== null && limit < 0 ? 'The server does not log slow commands.' : 'No slow commands.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="redis-server-foot">
        {log && `${log.entries.length} of ${log.total} entries`}
        {log?.maxLen != null && ` · the server keeps the last ${log.maxLen}`}
        {log && ' · time that a command waited for others is not counted'}
      </div>
    </>
  );
}
