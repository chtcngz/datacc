import { useState, type FormEvent } from 'react';
import type { ConnectPayload } from '../types';
import { DatabaseIcon } from './Icons';

interface ConnectScreenProps {
  onConnect: (payload: ConnectPayload) => Promise<void>;
}

const SSL_MODES = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;

export function ConnectScreen({ onConnect }: ConnectScreenProps) {
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [user, setUser] = useState('postgres');
  const [password, setPassword] = useState('');
  const [database, setDatabase] = useState('postgres');
  const [sslMode, setSslMode] = useState('prefer');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const parsedPort = Number.parseInt(port, 10);
    if (!host.trim()) {
      setError('Host is required.');
      return;
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setError('Port must be between 1 and 65535.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await onConnect({
        host: host.trim(),
        port: parsedPort,
        user: user.trim() || 'postgres',
        password,
        database: database.trim() || 'postgres',
        sslMode,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="gate-screen">
      <form className="gate-card" onSubmit={handleSubmit}>
        <div className="gate-header">
          <DatabaseIcon size={18} />
          <h1 className="gate-title">Connect to PostgreSQL</h1>
        </div>
        <p className="gate-subtitle">
          In-memory session only — connection credentials are never persisted to disk.
        </p>

        <div className="form-grid">
          <div className="form-row">
            <div className="form-field">
              <label htmlFor="pg-host">Host</label>
              <input
                id="pg-host"
                className="input"
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                autoFocus
                autoComplete="off"
              />
            </div>
            <div className="form-field">
              <label htmlFor="pg-port">Port</label>
              <input
                id="pg-port"
                className="input"
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
          </div>

          <div className="form-field">
            <label htmlFor="pg-db">Database</label>
            <input
              id="pg-db"
              className="input"
              type="text"
              value={database}
              onChange={(e) => setDatabase(e.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="form-field">
            <label htmlFor="pg-user">User</label>
            <input
              id="pg-user"
              className="input"
              type="text"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="form-field">
            <label htmlFor="pg-password">Password</label>
            <input
              id="pg-password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="form-field">
            <label htmlFor="pg-ssl">SSL Mode</label>
            <select
              id="pg-ssl"
              className="input"
              value={sslMode}
              onChange={(e) => setSslMode(e.target.value)}
            >
              {SSL_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          {error && <div className="form-error">{error}</div>}

          <button className="btn btn-primary" style={{ height: 32 }} type="submit" disabled={submitting}>
            {submitting ? 'Connecting…' : 'Connect'}
          </button>
        </div>
      </form>
    </div>
  );
}
