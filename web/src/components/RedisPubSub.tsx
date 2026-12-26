import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, fetchRedisChannels, publishRedisMessage, subscribeRedis } from '../api';
import { addBatch, EMPTY_LOG, filterMessages, MAX_SHOWN, parseChannels, type ShownMessage } from '../pubSub';
import type { RedisChannelsResponse } from '../types';
import { PlayIcon, TrashIcon } from './Icons';
import { JsonValue } from './JsonView';

interface RedisPubSubProps {
  /** What to show at the start of the header. */
  tabs: ReactNode;
  onAuthError: () => void;
}

/** Listens to channels while it is mounted, and publishes messages. */
export function RedisPubSub({ tabs, onAuthError }: RedisPubSubProps) {
  const [names, setNames] = useState('');
  const [state, setState] = useState<'off' | 'starting' | 'on'>('off');
  const [log, setLog] = useState(EMPTY_LOG);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<RedisChannelsResponse | null>(null);
  const [channel, setChannel] = useState('');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState('');
  const abort = useRef<AbortController | null>(null);
  const output = useRef<HTMLDivElement | null>(null);
  const atEnd = useRef(true);

  useEffect(() => () => abort.current?.abort(), []);

  const shown = filterMessages(log.shown, filter);
  useEffect(() => {
    const el = output.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [shown]);

  const fail = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onAuthError();
    else setError(err instanceof Error ? err.message : 'The request failed.');
  };

  const { channels, patterns } = parseChannels(names);
  const count = channels.length + patterns.length;

  const start = async () => {
    const ctl = new AbortController();
    abort.current = ctl;
    setState('starting');
    setError(null);
    setActive(null);
    try {
      await subscribeRedis({ channels, patterns }, ctl.signal, (batch) => {
        setState('on');
        setLog((l) => addBatch(l, batch));
      });
      if (!ctl.signal.aborted) setError('The connection to datacc was lost.');
    } catch (err) {
      if (!ctl.signal.aborted) fail(err);
    } finally {
      if (abort.current === ctl) setState('off');
    }
  };

  const publish = async () => {
    setError(null);
    setSent('');
    try {
      const { receivers } = await publishRedisMessage(channel, message);
      setSent(receivers === 1 ? '1 receiver' : `${receivers} receivers`);
      setMessage('');
    } catch (err) {
      fail(err);
    }
  };

  return (
    <section className="redis-cli" aria-label="Redis Pub/Sub">
      <div className="redis-cli-header">
        {tabs}
        <form
          className="redis-pubsub-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (state === 'off' && count > 0) void start();
          }}
        >
          <input
            type="text"
            className="input status-mono"
            style={{ flex: 1, minWidth: 80 }}
            placeholder="Channels, for example news user:*"
            aria-label="Channels to subscribe to"
            title="Separate channels with spaces. A name with * is a pattern."
            value={names}
            disabled={state !== 'off'}
            onChange={(e) => setNames(e.target.value)}
          />
          {state === 'off' ? (
            <button key="start" type="submit" className="btn btn-execute redis-server-btn" disabled={count === 0}>
              <PlayIcon size={10} />
              <span>Subscribe</span>
            </button>
          ) : (
            // Its own element: if this one became the submit button during the click, it would subscribe again.
            <button key="stop" type="button" className="btn redis-server-btn" onClick={() => abort.current?.abort()}>
              {state === 'on' && <span className="status-dot ok" />}
              Stop
            </button>
          )}
          <input
            type="text"
            className="input"
            style={{ width: 130 }}
            placeholder="Filter"
            aria-label="Filter messages"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button type="button" className="btn btn-icon btn-ghost dg-tb-btn" onClick={() => setLog(EMPTY_LOG)} title="Clear messages">
            <TrashIcon size={12} />
          </button>
        </form>
      </div>
      {error && <div className="inline-banner error" role="alert">{error}</div>}

      <div
        className="redis-cli-output"
        ref={output}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
        }}
      >
        {log.shown.length > 0 ? (
          shown.length > 0 ? shown.map((m) => <MessageRow key={m.id} m={m} />) : <div className="redis-pubsub-note">No message matches.</div>
        ) : state === 'on' ? (
          <div className="redis-pubsub-note">Listening. Messages appear here.</div>
        ) : (
          <div className="redis-pubsub-note">
            Messages that are published while you listen appear here.{' '}
            <button type="button" className="redis-key-link" onClick={() => void fetchRedisChannels().then(setActive).catch(fail)}>
              Show active channels
            </button>
          </div>
        )}
        {active && (
          <div className="redis-pubsub-channels">
            {active.channels.map((c) => (
              <button
                key={c.name}
                type="button"
                className="btn"
                disabled={state !== 'off'}
                title="Add to the channels"
                onClick={() => setNames((n) => (parseChannels(n).channels.includes(c.name) ? n : `${n.trim()} ${c.name}`.trim()))}
              >
                {c.name} <span className="redis-cli-time">{c.subscribers}</span>
              </button>
            ))}
            {active.channels.length === 0 && <span>Nobody listens to a channel now.</span>}
            {active.total > active.channels.length && <span>and {active.total - active.channels.length} more</span>}
            {active.patterns > 0 && <span>{active.patterns} subscribed to patterns</span>}
          </div>
        )}
      </div>
      {log.received > 0 && (
        <div className="redis-server-foot">
          {log.received.toLocaleString()} received
          {log.received > MAX_SHOWN && ` · the last ${MAX_SHOWN.toLocaleString()} are kept`}
          {log.dropped > 0 && ` · ${log.dropped.toLocaleString()} came too fast to be shown`}
        </div>
      )}

      <form
        className="redis-cli-input-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (channel) void publish();
        }}
      >
        <input type="text" className="input status-mono" style={{ width: 170 }} placeholder="Channel" aria-label="Channel to publish to" value={channel} onChange={(e) => setChannel(e.target.value)} />
        <input type="text" className="input status-mono" style={{ flex: 1 }} placeholder="Message to publish" aria-label="Message to publish" value={message} onChange={(e) => setMessage(e.target.value)} />
        {sent && <span className="redis-cli-time" role="status">{sent}</span>}
        <button type="submit" className="btn" disabled={!channel}>
          Publish
        </button>
      </form>
    </section>
  );
}

const MessageRow = memo(function MessageRow({ m }: { m: ShownMessage }) {
  return (
    <div className="redis-pubsub-row">
      <span className="redis-cli-time">{new Date(m.time).toLocaleTimeString()}</span>
      <span className="redis-pubsub-channel" title={m.pattern && `Matches ${m.pattern}`}>{m.channel}</span>
      <span className="redis-pubsub-text">
        {m.binary && <span className="truncated-badge">hex</span>}
        <JsonValue text={m.message} />
        {m.truncated && <span className="truncated-badge">first 16 KB of {(m.size / 1024).toFixed(0)} KB</span>}
      </span>
    </div>
  );
});
