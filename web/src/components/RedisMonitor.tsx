import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, monitorRedis } from '../api';
import { addCommands, clockTime, EMPTY_COMMANDS, matches, MAX_COMMANDS, topCommands, type ShownCommand } from '../monitorLog';
import { PlayIcon, TrashIcon } from './Icons';

interface RedisMonitorProps {
  /** What to show at the start of the header. */
  tabs: ReactNode;
  onAuthError: () => void;
}

const LENGTHS = [
  { seconds: 10, label: '10 seconds' },
  { seconds: 60, label: '1 minute' },
  { seconds: 300, label: '5 minutes' },
];

/** Shows the commands that all programs send to Redis, for a limited time. */
export function RedisMonitor({ tabs, onAuthError }: RedisMonitorProps) {
  const [seconds, setSeconds] = useState(60);
  const [state, setState] = useState<'off' | 'starting' | 'on'>('off');
  const [left, setLeft] = useState(0);
  const [log, setLog] = useState(EMPTY_COMMANDS);
  const [filter, setFilter] = useState('');
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const output = useRef<HTMLDivElement | null>(null);
  const atEnd = useRef(true);

  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    if (state !== 'on') return;
    const timer = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(timer);
  }, [state]);

  const shown = log.shown.filter((c) => matches(c, filter));
  useEffect(() => {
    const el = output.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [log, filter]);

  const start = async () => {
    const ctl = new AbortController();
    abort.current = ctl;
    let done = false;
    setState('starting');
    setError(null);
    setOver(false);
    setLeft(seconds);
    try {
      await monitorRedis(seconds, ctl.signal, (batch) => {
        setState('on');
        done = batch.done ?? false;
        setLog((l) => addCommands(l, batch, filterRef.current));
      });
      if (done) setOver(true);
      else if (!ctl.signal.aborted) setError('The connection to datacc was lost.');
    } catch (err) {
      if (ctl.signal.aborted) return;
      if (err instanceof ApiError && err.status === 401) onAuthError();
      else setError(err instanceof Error ? err.message : 'The request failed.');
    } finally {
      if (abort.current === ctl) setState('off');
    }
  };

  return (
    <section className="redis-cli" aria-label="Redis live commands">
      <div className="redis-cli-header">
        {tabs}
        <form
          className="redis-pubsub-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (state === 'off') void start();
          }}
        >
          {state === 'off' ? (
            <>
              <select className="input" style={{ width: 110 }} aria-label="How long to watch" value={seconds} onChange={(e) => setSeconds(Number(e.target.value))}>
                {LENGTHS.map((l) => (
                  <option key={l.seconds} value={l.seconds}>{l.label}</option>
                ))}
              </select>
              <button key="start" type="submit" className="btn btn-execute redis-server-btn">
                <PlayIcon size={10} />
                <span>Watch</span>
              </button>
            </>
          ) : (
            // Its own element: if this one became the submit button during the click, it would start again.
            <button key="stop" type="button" className="btn redis-server-btn" onClick={() => abort.current?.abort()}>
              {state === 'on' && <span className="status-dot ok" />}
              Stop{state === 'on' && ` (${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')})`}
            </button>
          )}
          <input
            type="text"
            className="input"
            style={{ flex: 1, minWidth: 80 }}
            placeholder="Filter by command, key, client or db0"
            aria-label="Filter commands"
            title="While a filter is set, only commands that match are kept"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button type="button" className="btn btn-icon btn-ghost dg-tb-btn" onClick={() => setLog(EMPTY_COMMANDS)} title="Clear commands">
            <TrashIcon size={12} />
          </button>
        </form>
      </div>
      {error && <div className="inline-banner error" role="alert">{error}</div>}

      <div
        className="redis-cli-output redis-monitor-output"
        ref={output}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
        }}
      >
        {shown.length > 0 ? (
          shown.map((c) => <CommandRow key={c.id} c={c} />)
        ) : log.seen > 0 ? (
          <div className="redis-pubsub-note">No command matches.</div>
        ) : state === 'on' ? (
          <div className="redis-pubsub-note">Watching. Commands appear here as programs send them.</div>
        ) : (
          <div className="redis-pubsub-note">
            See every command that programs send to this Redis, in all databases, with its values. Watching slows Redis down a little, so
            it stops by itself and does not start while Redis is busy.
          </div>
        )}
      </div>
      {(log.seen > 0 || over) && (
        <div className="redis-server-foot">
          {over && 'The time is over · '}
          {log.seen.toLocaleString()} {log.seen === 1 ? 'command' : 'commands'}
          {topCommands(log.counts, 5).map(([name, n]) => ` · ${name} ${n.toLocaleString()}`)}
          {log.shown.length === MAX_COMMANDS && ` · the last ${MAX_COMMANDS.toLocaleString()} are kept`}
          {log.dropped > 0 && ` · ${log.dropped.toLocaleString()} came too fast to be shown`}
        </div>
      )}
    </section>
  );
}

const CommandRow = memo(function CommandRow({ c }: { c: ShownCommand }) {
  return (
    <div className="redis-pubsub-row">
      <span className="redis-cli-time">{clockTime(c.time)}</span>
      <span className="redis-monitor-from" title={`Database ${c.db}, client ${c.client}`}>
        db{c.db} {c.client}
      </span>
      <span className="redis-pubsub-text">
        <span className="redis-monitor-name">{c.name}</span> {c.args}
        {c.truncated && <span className="truncated-badge">cut</span>}
      </span>
    </div>
  );
});
