import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchPgActivity, stopPgBackend } from '../api';
import { writeClipboard } from '../clipboard';
import { activityCounts, activityRows, formatSpan, lockText, stateOf, stopKind, timeOf, waitText, type BackendState } from '../serverActivity';
import { CloseIcon } from './Icons';
import type { PgActivity, PgBackend } from '../types';

/** The pause between two looks, and by how much longer than a look it is on a server that answers slowly. */
const PAUSE_MS = 2000;
const PAUSE_PER_LOOK = 10;

const STATE_LABEL: Record<BackendState, string> = {
  waiting: 'Waiting',
  running: 'Running',
  open: 'Idle in transaction',
  idle: 'Idle',
  hidden: 'Hidden',
};

const HOW = {
  cancel: { label: 'Stop', full: 'Stop query', sure: 'Stop it?', title: 'Stops the query. The connection stays; what the query changed is undone.' },
  terminate: { label: 'Disconnect', full: 'Disconnect', sure: 'Disconnect?', title: 'Ends the connection. Its open transaction is undone, and its program has to connect again.' },
};
type How = keyof typeof HOW;

const idOf = (b: PgBackend) => `${b.pid}:${b.started}`;

interface PgActivityViewProps {
  onOpenSql: (title: string, sql: string, database: string) => void;
  onAuthError: () => void;
}

/** What the connections of the server do now, who holds up whom, and a way to stop them. */
export function PgActivityView({ onOpenSql, onAuthError }: PgActivityViewProps) {
  const [activity, setActivity] = useState<PgActivity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [all, setAll] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null); // the button that was pressed once
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const authErrorRef = useRef(onAuthError);
  authErrorRef.current = onAuthError;

  const look = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await fetchPgActivity(signal);
      if (signal?.aborted) return;
      setActivity(next);
      setError(null);
    } catch (err) {
      if (signal?.aborted) return;
      if (err instanceof ApiError && err.status === 401) authErrorRef.current();
      else setError(err instanceof Error ? err.message : 'The activity could not be read.');
    }
  }, []);

  useEffect(() => {
    if (paused) return;
    const ctl = new AbortController();
    let timer = 0;
    const again = async () => {
      const from = performance.now();
      if (!document.hidden) await look(ctl.signal);
      if (!ctl.signal.aborted) timer = window.setTimeout(again, Math.max(PAUSE_MS, PAUSE_PER_LOOK * (performance.now() - from)));
    };
    void again();
    return () => {
      ctl.abort();
      window.clearTimeout(timer);
    };
  }, [paused, look]);

  const stop = async (b: PgBackend, how: How) => {
    const key = `${idOf(b)}:${b.queryStarted}`;
    setSure(null);
    setNotice(null);
    setStopping((s) => new Set(s).add(key));
    try {
      const stopped = await stopPgBackend(b, how);
      setNotice(
        !stopped ? `Nothing was stopped: what ${b.pid} did is already over.` : how === 'cancel' ? `Told ${b.pid} to stop its query.` : `Ended the connection ${b.pid}.`,
      );
      if (!stopped) setStopping((s) => new Set([...s].filter((k) => k !== key)));
      await look();
    } catch (err) {
      setStopping((s) => new Set([...s].filter((k) => k !== key)));
      if (err instanceof ApiError && err.status === 401) onAuthError();
      else setError(err instanceof Error ? err.message : 'It could not be stopped.');
    }
  };

  const stopButton = (b: PgBackend, how: How, place: string) => {
    const id = `${place}:${idOf(b)}:${b.queryStarted}:${how}`;
    const text = HOW[how];
    return (
      <button
        type="button"
        className={`btn redis-server-btn${sure === id ? ' btn-danger' : ''}`}
        disabled={!b.mayStop}
        title={b.mayStop ? text.title : `${activity?.user} may not stop this. It takes a superuser, or the role pg_signal_backend for ordinary users.`}
        onClick={(e) => {
          e.stopPropagation();
          if (sure === id) void stop(b, how);
          else setSure(id);
        }}
        onBlur={() => setSure((s) => (s === id ? null : s))}
      >
        {sure === id ? text.sure : place === 'row' ? text.label : text.full}
      </button>
    );
  };

  const counts = activity && activityCounts(activity);
  const rows = activity ? activityRows(activity.backends, all, filter) : [];
  const shown = activity?.backends.find((b) => idOf(b) === selected);
  const almostFull = activity && activity.connections >= 0.9 * activity.maxConnections;

  return (
    <>
      {activity && counts && (
        <div className="redis-memory-stats">
          <Stat label="Connections" value={`${activity.connections} of ${activity.maxConnections}`} tone={almostFull ? 'warn' : ''} />
          <Stat label="Running" value={String(counts.running)} />
          <Stat label="Waiting for a lock" value={String(counts.waiting)} tone={counts.waiting ? 'bad' : ''} />
          <Stat label="Idle in transaction" value={String(counts.open)} tone={counts.open ? 'warn' : ''} />
          <Stat label="Longest query" value={counts.longestMs === null ? '–' : formatSpan(counts.longestMs)} />
        </div>
      )}
      <div className="redis-server-tools">
        <input
          type="text"
          className="input"
          style={{ flex: 1, minWidth: 80 }}
          placeholder="Filter by query, user, database, program or PID"
          aria-label="Filter the connections"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <label className="pg-check" title="Connections that do nothing now, and those of others that this user may not look into">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          Show idle{counts ? ` (${counts.idle + counts.hidden})` : ''}
        </label>
        <button
          type="button"
          className="btn redis-server-btn"
          aria-pressed={paused}
          title={paused ? 'Read again every 2 seconds' : 'Keep the list as it is'}
          onClick={() => setPaused((p) => !p)}
        >
          {paused ? 'Resume' : 'Pause'}
        </button>
      </div>
      {error && <div className="inline-banner error">{error}</div>}
      <div className="redis-info-body">
        <table className="redis-kv-table dg-redis-table pg-table">
          <thead>
            <tr>
              <th style={{ width: 196 }}>State</th>
              <th style={{ width: 84 }} className="num">For</th>
              <th style={{ width: 74 }} className="num">PID</th>
              <th style={{ width: 210 }}>Who</th>
              <th>Query</th>
              <th style={{ width: 106 }} aria-label="Stop" />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ backend: b, depth, blocks }) => {
              const state = stateOf(b);
              const time = timeOf(b);
              const id = idOf(b);
              return (
                <tr key={id} className={`pg-row${selected === id ? ' selected' : ''}`} aria-selected={selected === id} onClick={() => setSelected(selected === id ? null : id)}>
                  <td>
                    <span className="pg-state" style={{ paddingLeft: Math.min(depth, 6) * 14 }}>
                      {depth > 0 && <span className="pg-under" aria-hidden="true">└</span>}
                      <span className={`pg-dot s-${state}`} />
                      {STATE_LABEL[state]}
                      {blocks > 0 && (
                        <span className="pg-blocks" title={`${blocks} ${blocks === 1 ? 'connection waits' : 'connections wait'} for this one`}>
                          Blocks {blocks}
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="status-mono num">{time === null ? '–' : formatSpan(time)}</td>
                  <td className="status-mono num">{b.pid}</td>
                  <td className="pg-cut" title={whoText(b)}>
                    {b.kind === 'autovacuum' ? 'Autovacuum' : b.app || b.user}
                    <span className="pg-dim"> {b.kind === 'autovacuum' ? b.database : b.app ? `${b.user}@${b.database}` : b.database}</span>
                  </td>
                  <td className="status-mono">
                    <div className="pg-query-cell">
                      <button type="button" className="pg-query" title={b.query} aria-expanded={selected === id}>
                        {b.hidden ? <span className="pg-dim">Not shown to {activity?.user}</span> : b.query.replace(/\s+/g, ' ').trim() || '–'}
                      </button>
                      {state === 'waiting' && <span className="pg-wait" title={waitText(b)}>for {lockText(b)}</span>}
                    </div>
                  </td>
                  <td className="pg-action">
                    {stopping.has(`${id}:${b.queryStarted}`) ? <span className="pg-dim">Stopping…</span> : stopButton(b, stopKind(b), 'row')}
                  </td>
                </tr>
              );
            })}
            {activity && rows.length === 0 && (
              <tr>
                <td colSpan={6} className="lf-empty">
                  {filter.trim() ? 'No connection matches.' : 'Nothing runs now, and no transaction was left open.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {!activity && !error && <div className="results-empty">Reading…</div>}
      </div>
      {shown && (
        <div className="pg-detail" role="region" aria-label={`Connection ${shown.pid}`}>
          <div className="pg-detail-head">
            <span className="pg-detail-who">
              <span className="status-mono">{shown.pid}</span> · {whoText(shown)}
            </span>
            <button type="button" className="btn redis-server-btn" disabled={!shown.query} onClick={() => void writeClipboard(shown.query).catch(() => {})}>
              Copy query
            </button>
            <button type="button" className="btn redis-server-btn" disabled={!shown.query} onClick={() => onOpenSql(`Query of ${shown.pid}`, shown.query, shown.database)}>
              Open in console
            </button>
            <span className="toolbar-sep" />
            {stopKind(shown) === 'cancel' && stopButton(shown, 'cancel', 'detail')}
            {stopButton(shown, 'terminate', 'detail')}
            <button type="button" className="btn btn-icon btn-ghost" onClick={() => setSelected(null)} title="Close the details" aria-label="Close the details">
              <CloseIcon size={12} />
            </button>
          </div>
          <div className="pg-detail-facts">
            {factsOf(shown).map((f) => (
              <span key={f}>{f}</span>
            ))}
          </div>
          {!shown.hidden && <pre className="status-mono">{shown.query}{shown.queryCut && ' …'}</pre>}
        </div>
      )}
      <div className="redis-server-foot" role="status">
        {[
          notice,
          activity && activity.hidden > 0 && `${activity.hidden} ${activity.hidden === 1 ? 'connection' : 'connections'} of others: ${activity.user} may not see what they do (the role pg_read_all_stats may)`,
          activity && activity.prepared > 0 && `${activity.prepared} prepared ${activity.prepared === 1 ? 'transaction' : 'transactions'}: they keep their locks until COMMIT PREPARED or ROLLBACK PREPARED`,
          paused ? 'Paused' : 'Read every 2 seconds while this is open',
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
    </>
  );
}

function whoText(b: PgBackend): string {
  if (b.kind === 'autovacuum') return `Autovacuum, the server's own cleaning, in ${b.database}`;
  return [b.app, `${b.user}@${b.database}`, b.client && `from ${b.client}`].filter(Boolean).join(' · ');
}

function factsOf(b: PgBackend): string[] {
  const state = stateOf(b);
  return [
    waitText(b),
    b.lockMode && `Wants ${b.lockMode}`,
    state === 'open' && b.stateMs !== null && `Nothing has run in it for ${formatSpan(b.stateMs)}; below is its last query`,
    state === 'idle' && 'Below is its last query',
    b.txMs !== null && `Transaction open for ${formatSpan(b.txMs)}`,
    b.started !== null && `Connected since ${new Date(b.started / 1000).toLocaleString()}`,
    b.queryCut && 'The server keeps only the beginning of a long query (track_activity_query_size)',
  ].filter((f): f is string => Boolean(f));
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: '' | 'warn' | 'bad' }) {
  return (
    <div className="redis-stat-card">
      <div className="redis-memory-label">{label}</div>
      <div className={`redis-stat-value status-mono${tone ? ` pg-${tone}` : ''}`}>{value}</div>
    </div>
  );
}
