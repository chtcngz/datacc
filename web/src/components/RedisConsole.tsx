import { useEffect, useRef, useState } from 'react';
import { executeRedisCommand } from '../api';
import { PlayIcon, TerminalIcon, TrashIcon } from './Icons';

interface RedisConsoleProps {
  db: number;
  onCommandExecuted: (args: string[]) => void;
}

interface LogEntry {
  id: number;
  command: string;
  formatted: string;
  resultType: string;
  durationMs: number;
}

const QUICK_COMMANDS = ['PING', 'DBSIZE', 'INFO server'];
const MUTATING_CMDS = new Set([
  'SET',
  'DEL',
  'EXPIRE',
  'PERSIST',
  'RENAME',
  'RENAMENX',
  'HSET',
  'HDEL',
  'LPUSH',
  'RPUSH',
  'LSET',
  'LREM',
  'SADD',
  'SREM',
  'ZADD',
  'ZREM',
  'SELECT',
  'FLUSHDB',
  'FLUSHALL',
]);

export function RedisConsole({ db, onCommandExecuted }: RedisConsoleProps) {
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState<number>(-1);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const seqRef = useRef(0);
  const outputRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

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
        onCommandExecuted(res.args);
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
          <TerminalIcon size={13} />
          <span style={{ fontWeight: 600, fontSize: 11.5 }}>Redis Console</span>
          <span className="db-context-chip">db{db}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {QUICK_COMMANDS.map((qc) => (
            <button
              key={qc}
              type="button"
              className="btn"
              style={{ height: 21, padding: '0 6px', fontSize: 10.5 }}
              disabled={running}
              onClick={() => void runCommand(qc)}
            >
              {qc}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            style={{ width: 22, height: 22 }}
            onClick={() => setLogs([])}
            title="Clear output"
          >
            <TrashIcon size={11} />
          </button>
        </div>
      </div>

      <div className="redis-cli-output" ref={outputRef}>
        {logs.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>
            Type a Redis command below (e.g. PING, GET mykey, SET demo:1 "hello") and press Enter.
          </div>
        ) : (
          logs.map((entry) => (
            <div key={entry.id} className="redis-cli-entry">
              <div className="redis-cli-cmd">
                <span className="redis-cli-prompt">redis:db{db}&gt;</span>
                <span>{entry.command}</span>
                <span className="redis-cli-time">{entry.durationMs.toFixed(2)} ms</span>
              </div>
              <pre
                className={`redis-cli-result${entry.resultType === 'error' ? ' is-error' : ''}`}
              >
                {entry.formatted}
              </pre>
            </div>
          ))
        )}
      </div>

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
          placeholder='Enter command (e.g. SET qa:key "value")'
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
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
        <button
          type="submit"
          className="btn btn-execute"
          disabled={running || !input.trim()}
        >
          <PlayIcon size={10} />
          <span>Run</span>
        </button>
      </form>
    </section>
  );
}
