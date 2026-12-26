import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { executeRedisCommand } from '../api';
import { resultLines } from '../redisResult';
import { PlayIcon, TrashIcon } from './Icons';
import { JsonValue } from './JsonView';

interface RedisConsoleProps {
  /** What to show at the start of the header. */
  tabs: ReactNode;
  db: number;
  /** With the logical database the console is on after the command. */
  onCommandExecuted: (db: number) => void;
}

interface LogEntry {
  id: number;
  command: string;
  formatted: string;
  resultType: string;
  durationMs: number;
}

const QUICK_COMMANDS = ['PING', 'DBSIZE', 'INFO memory', 'INFO clients'];
const REDIS_CMDS = [
  'GET', 'SET', 'SETEX', 'MGET', 'DEL', 'UNLINK', 'EXISTS', 'EXPIRE', 'TTL', 'PTTL', 'PERSIST',
  'TYPE', 'RENAME', 'RENAMENX', 'INCR', 'DECR', 'INCRBY', 'APPEND', 'STRLEN',
  'SCAN', 'DBSIZE', 'INFO', 'PING', 'SELECT', 'CONFIG GET',
  'HGET', 'HSET', 'HGETALL', 'HDEL', 'HLEN', 'HKEYS', 'HVALS',
  'LPUSH', 'RPUSH', 'LPOP', 'RPOP', 'LRANGE', 'LLEN', 'LSET', 'LREM',
  'SADD', 'SREM', 'SMEMBERS', 'SCARD', 'SISMEMBER',
  'ZADD', 'ZREM', 'ZRANGE', 'ZREVRANGE', 'ZSCORE', 'ZCARD',
  'XADD', 'XRANGE', 'XLEN', 'XDEL',
];
const MUTATING_CMDS = new Set([
  'SET', 'SETEX', 'DEL', 'UNLINK', 'EXPIRE', 'PERSIST', 'RENAME', 'RENAMENX',
  'HSET', 'HDEL', 'LPUSH', 'RPUSH', 'LPOP', 'RPOP', 'LSET', 'LREM',
  'SADD', 'SREM', 'ZADD', 'ZREM', 'XADD', 'XDEL', 'SELECT', 'FLUSHDB', 'FLUSHALL',
]);

/** A command's result; the values in it that are JSON can be opened. */
const CommandResult = memo(function CommandResult({ text }: { text: string }) {
  return (
    <>
      {resultLines(text).map((line, i) => (
        <span key={i}>
          {i > 0 && '\n'}
          {line.before}
          {line.json === null ? line.rest : <JsonValue text={line.json} />}
        </span>
      ))}
    </>
  );
});

export function RedisConsole({ tabs, db, onCommandExecuted }: RedisConsoleProps) {
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState<number>(-1);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [acIdx, setAcIdx] = useState(0);
  const seqRef = useRef(0);
  const outputRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  const suggestions = useMemo(() => {
    const trimmed = input.trimStart();
    if (!trimmed || trimmed.includes(' ')) return [];
    const upper = trimmed.toUpperCase();
    return REDIS_CMDS.filter((c) => c.startsWith(upper) && c !== upper).slice(0, 6);
  }, [input]);

  useEffect(() => {
    setAcIdx(0);
  }, [suggestions.length]);

  const runCommand = async (raw: string) => {
    const cmd = raw.trim();
    if (!cmd || running) return;
    setRunning(true);
    setHistory((prev) => (prev[0] === cmd ? prev : [cmd, ...prev.slice(0, 49)]));
    setHistIdx(-1);
    setInput('');
    try {
      const res = await executeRedisCommand(cmd);
      seqRef.current += 1;
      setLogs((prev) => [
        ...prev,
        {
          id: seqRef.current,
          command: cmd,
          formatted: res.formatted,
          resultType: res.resultType,
          durationMs: res.durationMs,
        },
      ]);
      const head = res.args[0]?.toUpperCase();
      if (head && MUTATING_CMDS.has(head)) {
        onCommandExecuted(res.db);
      }
    } catch (err) {
      seqRef.current += 1;
      setLogs((prev) => [
        ...prev,
        {
          id: seqRef.current,
          command: cmd,
          formatted: `(error) ${err instanceof Error ? err.message : 'command failed'}`,
          resultType: 'error',
          durationMs: 0,
        },
      ]);
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="redis-cli" aria-label="Redis CLI Console">
      <div className="redis-cli-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {tabs}
          <span className="db-context-chip">db{db}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {QUICK_COMMANDS.map((qc) => (
            <button
              key={qc}
              type="button"
              className="btn"
              style={{ height: 22, padding: '0 7px', fontSize: 11 }}
              disabled={running}
              onClick={() => void runCommand(qc)}
            >
              {qc}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-icon btn-ghost dg-tb-btn"
            onClick={() => setLogs([])}
            title="Clear output"
          >
            <TrashIcon size={12} />
          </button>
        </div>
      </div>

      <div className="redis-cli-output" ref={outputRef}>
        {logs.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>
            Type a Redis command below (e.g. PING, GET mykey, SET demo:1 &quot;hello&quot;) and press Enter.
          </div>
        ) : (
          logs.map((entry) => (
            <div key={entry.id} className="redis-cli-entry">
              <div className="redis-cli-cmd">
                <span className="redis-cli-prompt">redis:db{db}&gt;</span>
                <span>{entry.command}</span>
                <span className="redis-cli-time">{entry.durationMs.toFixed(2)} ms</span>
              </div>
              <pre className={`redis-cli-result${entry.resultType === 'error' ? ' is-error' : ''}`}>
                <CommandResult text={entry.formatted} />
              </pre>
            </div>
          ))
        )}
      </div>

      <div className="redis-cli-input-wrap">
        {suggestions.length > 0 && (
          <div className="redis-cli-ac" role="listbox">
            {suggestions.map((cmd, idx) => (
              <button
                key={cmd}
                type="button"
                className={`redis-cli-ac-item${idx === acIdx ? ' active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setInput(`${cmd} `);
                }}
              >
                {cmd}
              </button>
            ))}
          </div>
        )}

        <form
          className="redis-cli-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            void runCommand(input);
          }}
        >
          <span className="redis-cli-prompt">redis:db{db}&gt;</span>
          <input
            type="text"
            className="redis-cli-input"
            placeholder='Enter command (e.g. SET qa:key "value") — Tab to autocomplete'
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (suggestions.length > 0 && e.key === 'Tab') {
                e.preventDefault();
                setInput(`${suggestions[acIdx] ?? suggestions[0]} `);
                return;
              }
              if (e.key === 'ArrowUp' && history.length > 0) {
                e.preventDefault();
                const next = Math.min(history.length - 1, histIdx + 1);
                setHistIdx(next);
                setInput(history[next]);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (histIdx <= 0) {
                  setHistIdx(-1);
                  setInput('');
                } else {
                  const next = histIdx - 1;
                  setHistIdx(next);
                  setInput(history[next]);
                }
              }
            }}
          />
          <button type="submit" className="btn btn-execute" disabled={running || !input.trim()}>
            <PlayIcon size={10} />
            <span>Run</span>
          </button>
        </form>
      </div>
    </section>
  );
}
