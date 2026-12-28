import { useState, type FormEvent } from 'react';
import { ENGINE_LABEL, ENGINES } from '../engines';
import { kafkaFieldsOf, kafkaPayload } from '../kafkaForm';
import { natsConnectProblem, natsFieldsOf, natsPayload } from '../natsForm';
import { useKept } from '../kept';
import { hasSsh, sshOf, sshPayload, sshProblem } from '../ssh';
import { keptDetail, lastUsedFirst, type KeptConnection } from '../keptSources';
import { redisTlsOf } from '../redisTls';
import type {
  ConnectPayload,
  EngineMode,
  KafkaConnectPayload,
  KafkaFields,
  KafkaSession,
  NatsConnectPayload,
  NatsFields,
  NatsSession,
  RedisConnectPayload,
  RedisTlsFields,
  SshFields,
  ThemeMode,
} from '../types';
import { EngineIcon } from './EngineIcon';
import { CloseIcon, DataccLogoIcon, EyeIcon, EyeOffIcon, HttpIcon, LockIcon, MoonIcon, PowerIcon, SunIcon } from './Icons';
import { KafkaForm } from './KafkaForm';
import { NatsForm } from './NatsForm';
import { RedisTlsForm } from './RedisTlsForm';
import { SshForm } from './SshForm';

interface ConnectScreenProps {
  initialEngine?: EngineMode;
  onConnect: (payload: ConnectPayload, save?: boolean) => Promise<void>;
  onConnectRedis: (payload: RedisConnectPayload, save?: boolean) => Promise<void>;
  onConnectKafka: (payload: KafkaConnectPayload, save?: boolean) => Promise<void>;
  kafkaSession: KafkaSession | null;
  onConnectNats: (payload: NatsConnectPayload, save?: boolean) => Promise<void>;
  natsSession: NatsSession | null;
  /** Connects to one of the connections that are kept on this computer. */
  onOpenKept: (k: KeptConnection) => Promise<void>;
  onForgetKept: (id: string) => void;
  /** Ends datacc, where the page may. */
  onQuit?: () => void;
  /** Goes on without a connection, to the API client. */
  onHttp?: () => void;
  onClose?: () => void;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
}

const SSL_MODES = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;

export function ConnectScreen({
  initialEngine = 'postgres',
  onConnect,
  onConnectRedis,
  onConnectKafka,
  kafkaSession,
  onConnectNats,
  natsSession,
  onOpenKept,
  onForgetKept,
  onQuit,
  onHttp,
  onClose,
  theme = 'dark',
  onToggleTheme,
}: ConnectScreenProps) {
  const [engine, setEngine] = useState<EngineMode>(initialEngine);
  const [showPgPass, setShowPgPass] = useState(false);
  const [showRedisPass, setShowRedisPass] = useState(false);

  // PostgreSQL fields
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [user, setUser] = useState('postgres');
  const [password, setPassword] = useState('');
  const [database, setDatabase] = useState('postgres');
  const [sslMode, setSslMode] = useState('prefer');

  // Redis fields
  const [rHost, setRHost] = useState('127.0.0.1');
  const [rPort, setRPort] = useState('6379');
  const [rDB, setRDB] = useState('0');
  const [rUser, setRUser] = useState('');
  const [rPassword, setRPassword] = useState('');
  const [rTLS, setRTLS] = useState(false);
  const [rCerts, setRCerts] = useState<RedisTlsFields>({});

  const [kafka, setKafka] = useState<KafkaFields>(() => kafkaFieldsOf(kafkaSession));
  const [nats, setNats] = useState<NatsFields>(() => natsFieldsOf(natsSession));

  const [tunnels, setTunnels] = useState<Record<EngineMode, SshFields>>(() => ({ postgres: {}, redis: {}, kafka: sshOf(kafkaSession), nats: sshOf(natsSession) }));
  const ssh = tunnels[engine];

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const kept = useKept();
  const saved = lastUsedFirst(kept.list, engine);
  const [save, setSave] = useState(true);

  const openKept = async (k: KeptConnection) => {
    setError('');
    setSubmitting(true);
    try {
      await onOpenKept(k);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      setError(`${k.name}: ${k.engine === 'nats' ? natsConnectProblem(message, natsFieldsOf(k.data as unknown as NatsSession), true) : message || 'Connection failed.'}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = sshProblem(ssh);
    setError(problem);
    if (problem) return;
    if (engine === 'postgres') {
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
      try {
        await onConnect({
          host: host.trim(),
          port: parsedPort,
          user: user.trim() || 'postgres',
          password,
          database: database.trim() || 'postgres',
          sslMode,
          ...sshPayload(ssh),
        }, save);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Connection failed.');
      } finally {
        setSubmitting(false);
      }
    } else if (engine === 'kafka') {
      const payload = kafkaPayload(kafka, kafkaSession);
      if (typeof payload === 'string') {
        setError(payload);
        return;
      }
      setSubmitting(true);
      try {
        await onConnectKafka({ ...payload, ...sshPayload(ssh) }, save);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Kafka connection failed.');
      } finally {
        setSubmitting(false);
      }
    } else if (engine === 'nats') {
      const payload = natsPayload(nats, natsSession);
      if (typeof payload === 'string') {
        setError(payload);
        return;
      }
      setSubmitting(true);
      try {
        await onConnectNats({ ...payload, ...sshPayload(ssh) }, save);
      } catch (err) {
        setError(natsConnectProblem(err instanceof Error ? err.message : '', nats, kept.on || hasSsh(ssh)));
      } finally {
        setSubmitting(false);
      }
    } else {
      const parsedPort = Number.parseInt(rPort, 10);
      const parsedDB = Number.parseInt(rDB, 10);
      if (!rHost.trim()) {
        setError('Redis host is required.');
        return;
      }
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        setError('Port must be between 1 and 65535.');
        return;
      }
      if (!Number.isInteger(parsedDB) || parsedDB < 0 || parsedDB > 255) {
        setError('DB index must be between 0 and 255.');
        return;
      }
      setSubmitting(true);
      try {
        await onConnectRedis({
          host: rHost.trim(),
          port: parsedPort,
          username: rUser.trim(),
          password: rPassword,
          db: parsedDB,
          tls: rTLS,
          ...(rTLS ? redisTlsOf(rCerts) : {}),
          ...sshPayload(ssh),
        }, save);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Redis connection failed.');
      } finally {
        setSubmitting(false);
      }
    }
  };

  const saveChoice = kept.on && (
    <label className="system-toggle">
      <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
      <span>Save this connection, with its password</span>
    </label>
  );

  const tunnel = <SshForm key={engine} value={ssh} onChange={(patch) => setTunnels((t) => ({ ...t, [engine]: { ...t[engine], ...patch } }))} />;

  const card = (
      <form className="gate-card gate-card-connect" onSubmit={handleSubmit} onClick={(e) => e.stopPropagation()}>
        <div className="gate-header" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <DataccLogoIcon size={30} />
            <div>
              <h1 className="gate-title">
                datacc — Connect to {ENGINE_LABEL[engine]}
              </h1>
              <span className="gate-trust-pill">
                <LockIcon size={10} />
                <span>{kept.on ? 'Encrypted on this computer' : 'Kept in memory only, not saved'}</span>
              </span>
            </div>
          </div>
          {onClose && (
            <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
              <CloseIcon size={12} />
            </button>
          )}
        </div>
        <p className="gate-subtitle">
          {kept.on
            ? 'Connections are saved encrypted, with the key in the key store of this computer.'
            : 'Connection credentials stay strictly in server memory and are never persisted to disk.'}
        </p>

        <div className="engine-tabs" role="tablist">
          {ENGINES.map((mode) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={engine === mode}
              className={`engine-tab${engine === mode ? ' active' : ''}`}
              onClick={() => {
                setEngine(mode);
                setError('');
              }}
            >
              <EngineIcon engine={mode} size={14} />
              <span>{ENGINE_LABEL[mode]}</span>
            </button>
          ))}
        </div>

        {kept.problem && <div className="form-error kept-problem">Nothing is saved for the next start: {kept.problem}</div>}
        {saved.length > 0 && (
          <div className="kept-list" role="list" aria-label="Saved connections">
            {saved.map((k) => (
              <div key={k.id} className="kept-row" role="listitem">
                <button type="button" className="kept-open" disabled={submitting} onClick={() => void openKept(k)} title={`Connect to ${k.name}`}>
                  <EngineIcon engine={k.engine} size={15} />
                  <span className="kept-name">{k.name}</span>
                  <span className="kept-detail">{keptDetail(k)}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost btn-remove"
                  title="Forget this connection"
                  aria-label={`Forget ${k.name}`}
                  onClick={() => onForgetKept(k.id)}
                >
                  <CloseIcon size={10} />
                </button>
              </div>
            ))}
          </div>
        )}

        {engine === 'postgres' ? (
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
              <div className="input-with-action">
                <input
                  id="pg-password"
                  className="input"
                  type={showPgPass ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="input-action-btn"
                  onClick={() => setShowPgPass((v) => !v)}
                  aria-label={showPgPass ? 'Hide password' : 'Show password'}
                >
                  {showPgPass ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
                </button>
              </div>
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

            {tunnel}
            {saveChoice}
            {error && <div className="form-error">{error}</div>}

            <button className="btn btn-primary" style={{ height: 32 }} type="submit" disabled={submitting}>
              {submitting ? 'Connecting…' : 'Connect'}
            </button>
          </div>
        ) : engine === 'kafka' ? (
          <div className="form-grid">
            <KafkaForm value={kafka} session={kafkaSession} onChange={(patch) => setKafka((k) => ({ ...k, ...patch }))} />

            {tunnel}
            {saveChoice}
            {error && <div className="form-error">{error}</div>}

            <button className="btn btn-primary" style={{ height: 32 }} type="submit" disabled={submitting}>
              {submitting ? 'Connecting…' : 'Connect to Kafka'}
            </button>
          </div>
        ) : engine === 'nats' ? (
          <div className="form-grid">
            <NatsForm value={nats} session={natsSession} onChange={setNats} />

            {tunnel}
            {saveChoice}
            {error && <div className="form-error">{error}</div>}

            <button className="btn btn-primary" style={{ height: 32 }} type="submit" disabled={submitting}>
              {submitting ? 'Connecting…' : 'Connect to NATS'}
            </button>
          </div>
        ) : (
          <div className="form-grid">
            <div className="form-row">
              <div className="form-field">
                <label htmlFor="redis-host">Host</label>
                <input
                  id="redis-host"
                  className="input"
                  type="text"
                  value={rHost}
                  onChange={(e) => setRHost(e.target.value)}
                  autoFocus
                  autoComplete="off"
                />
              </div>
              <div className="form-field">
                <label htmlFor="redis-port">Port</label>
                <input
                  id="redis-port"
                  className="input"
                  type="number"
                  min={1}
                  max={65535}
                  value={rPort}
                  onChange={(e) => setRPort(e.target.value)}
                />
              </div>
            </div>

            <div className="form-row">
              <div className="form-field">
                <label htmlFor="redis-user">Username (ACL optional)</label>
                <input
                  id="redis-user"
                  className="input"
                  type="text"
                  value={rUser}
                  onChange={(e) => setRUser(e.target.value)}
                  placeholder="default"
                  autoComplete="off"
                />
              </div>
              <div className="form-field">
                <label htmlFor="redis-db">DB</label>
                <input
                  id="redis-db"
                  className="input"
                  type="number"
                  min={0}
                  max={255}
                  value={rDB}
                  onChange={(e) => setRDB(e.target.value)}
                />
              </div>
            </div>

            <div className="form-field">
              <label htmlFor="redis-password">Password</label>
              <div className="input-with-action">
                <input
                  id="redis-password"
                  className="input"
                  type={showRedisPass ? 'text' : 'password'}
                  value={rPassword}
                  onChange={(e) => setRPassword(e.target.value)}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="input-action-btn"
                  onClick={() => setShowRedisPass((v) => !v)}
                  aria-label={showRedisPass ? 'Hide password' : 'Show password'}
                >
                  {showRedisPass ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
                </button>
              </div>
            </div>

            <label className="system-toggle">
              <input
                type="checkbox"
                checked={rTLS}
                onChange={(e) => setRTLS(e.target.checked)}
              />
              <span>Use TLS</span>
            </label>
            {rTLS && <RedisTlsForm value={rCerts} onChange={(patch) => setRCerts((c) => ({ ...c, ...patch }))} />}

            {tunnel}
            {saveChoice}
            {error && <div className="form-error">{error}</div>}

            <button className="btn btn-primary" style={{ height: 32 }} type="submit" disabled={submitting}>
              {submitting ? 'Connecting…' : 'Connect to Redis'}
            </button>
          </div>
        )}
        {onHttp && (
          <button type="button" className="gate-http-card" onClick={onHttp}>
            <HttpIcon size={18} />
            <span className="gate-http-copy">
              <strong>Open API Client</strong>
              <span>Send HTTP requests &amp; import curl / Postman without a connection</span>
            </span>
            <span className="gate-http-arrow">→</span>
          </button>
        )}
      </form>
  );

  if (onClose) {
    return card;
  }
  return (
    <div className="gate-screen">
      {onToggleTheme && (
        <button
          type="button"
          className="btn btn-icon gate-theme-btn"
          onClick={onToggleTheme}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          aria-label="Toggle theme"
        >
          {theme === 'dark' ? <SunIcon size={14} /> : <MoonIcon size={14} />}
        </button>
      )}
      {onQuit && (
        <button type="button" className="btn btn-icon gate-theme-btn gate-quit-btn" onClick={onQuit} title="Quit datacc" aria-label="Quit datacc">
          <PowerIcon size={14} />
        </button>
      )}
      {card}
    </div>
  );
}
