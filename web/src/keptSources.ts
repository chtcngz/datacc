import type { ConnectPayload, DataSourceConfig, EngineMode, KafkaConnectPayload, NatsConnectPayload, RedisConnectPayload, RedisDataSourceConfig, SshFields } from './types';
import { hiddenSsh, keptSsh, sameWay, sshPayload, withoutSsh } from './ssh.ts';

/** A connection that datacc on this computer keeps (/api/keep). Its secrets stay on the server. */
export interface KeptConnection {
  id: string;
  engine: EngineMode;
  name: string;
  /** When it was last connected to, in ms; 0: never. */
  at: number;
  data: Record<string, unknown>;
  /** The secrets that are held, by the names of their fields. */
  secrets: string[];
}

/** What is sent to keep one. */
export interface KeepRequest {
  engine: EngineMode;
  name: string;
  data: Record<string, unknown>;
  /** Secrets that stay as they are kept, as the page does not know them. */
  keep: string[];
  /** The connection this one is a copy of. */
  from?: string;
  /** It was connected to just now. */
  used?: boolean;
}

/** Added to a request to connect, whose empty fields then take the kept secrets. */
export interface KeptSecrets {
  keptId?: string;
  keptSecrets?: string[];
}

const TLS_SECRETS = ['tlsCert', 'tlsKey'];

const knowsSsh = (k: KeptConnection) => k.secrets.includes('sshPassword') || k.secrets.includes('sshKey');

export function pgSource(k: KeptConnection): DataSourceConfig {
  const d = k.data as Partial<DataSourceConfig>;
  return {
    color: 'none',
    host: '127.0.0.1',
    port: 5432,
    user: 'postgres',
    database: 'postgres',
    sslMode: 'prefer',
    ...d,
    id: k.id,
    name: k.name,
    password: '',
    useCurrentPassword: k.secrets.includes('password'),
    useCurrentSsh: knowsSsh(k),
  };
}

export function redisSource(k: KeptConnection): RedisDataSourceConfig {
  const d = k.data as Partial<RedisDataSourceConfig>;
  return {
    color: 'none',
    host: '127.0.0.1',
    port: 6379,
    username: '',
    db: 0,
    tls: false,
    ...d,
    id: k.id,
    name: k.name,
    password: '',
    useCurrentPassword: k.secrets.includes('password'),
    useCurrentTls: k.secrets.includes('tlsKey'),
    useCurrentSsh: knowsSsh(k),
  };
}

/** The secrets of a data source that the page does not know. */
function hidden(ds: DataSourceConfig | RedisDataSourceConfig): string[] {
  const names: string[] = [];
  if (!ds.password && ds.useCurrentPassword) names.push('password');
  if ('tls' in ds && ds.tls && ds.useCurrentTls && !ds.tlsCert && !ds.tlsKey) names.push(...TLS_SECRETS);
  return [...names, ...hiddenSsh(ds)];
}

export function keptSecretsOf(ds: DataSourceConfig | RedisDataSourceConfig): KeptSecrets {
  const names = hidden(ds);
  return names.length ? { keptId: ds.secretsFrom ?? ds.id, keptSecrets: names } : {};
}

/** How a data source is kept. */
export function keepRequest(engine: 'postgres' | 'redis', ds: DataSourceConfig | RedisDataSourceConfig): KeepRequest {
  const { id: _id, name, serverVersion: _v, isAuto: _a, useCurrentPassword: _p, transient: _t, secretsFrom, usedAt: _u, ...data } = ds;
  const rest: Record<string, unknown> = { ...withoutSsh(data), ...keptSsh(ds, ds.savePassword !== false) };
  delete rest.useCurrentTls;
  if (ds.savePassword === false) return { engine, name, data: { ...rest, password: '' }, keep: hidden(ds).filter((n) => n !== 'password' && !n.startsWith('ssh')), ...(secretsFrom ? { from: secretsFrom } : {}) };
  return { engine, name, data: rest, keep: hidden(ds), ...(secretsFrom ? { from: secretsFrom } : {}) };
}

/** The data source that a session is of. */
export function sourceOfSession<T extends { host: string; port: number } & SshFields>(
  sources: readonly T[],
  session: { host: string; port: number; user?: string; username?: string; database?: string } & SshFields,
): T | undefined {
  const userOf = (x: object) => (x as { user?: string }).user ?? (x as { username?: string }).username ?? '';
  const same = sources.filter((s) => s.host === session.host && Number(s.port) === session.port && userOf(s) === userOf(session) && sameWay(s, session));
  return same.find((s) => (s as { database?: string }).database === session.database) ?? same[0];
}

const PLACE: Record<EngineMode, string[]> = {
  postgres: ['host', 'port', 'user', 'database'],
  redis: ['host', 'port', 'username'],
  kafka: ['brokers', 'username'],
  nats: ['host', 'port', 'domain', 'login', 'user'],
};

/** The kept connection to the same place with the same user. */
export function findKept(list: readonly KeptConnection[], engine: EngineMode, data: object): KeptConnection | undefined {
  const d = data as Record<string, unknown>;
  return list.find((k) => k.engine === engine && PLACE[engine].every((f) => String(k.data[f] ?? '') === String(d[f] ?? '')) && sameWay(k.data, d));
}

/** The connections of an engine, the last used first. */
export function lastUsedFirst(list: readonly KeptConnection[], engine?: EngineMode): KeptConnection[] {
  return list.filter((k) => !engine || k.engine === engine).sort((a, b) => b.at - a.at);
}

/** The request to connect to a kept Kafka or NATS. */
export function keptPayload(k: KeptConnection): (KafkaConnectPayload | NatsConnectPayload) & KeptSecrets {
  return { ...(k.data as unknown as KafkaConnectPayload | NatsConnectPayload), keepSecrets: false, keptId: k.id, keptSecrets: k.secrets };
}

/** How a Kafka, a NATS or a Redis is kept that was connected to through the form. */
export function keepPayload(
  engine: 'kafka' | 'nats' | 'redis',
  payload: KafkaConnectPayload | NatsConnectPayload | RedisConnectPayload,
  before: KeptConnection | undefined,
): KeepRequest {
  const data: Record<string, unknown> = { ...payload };
  const kept = data.keepSecrets === true;
  const ssh = hiddenSsh(payload);
  for (const field of ['keepSecrets', 'keptId', 'keptSecrets', 'useCurrentPassword', 'useCurrentTls', 'useCurrentSsh']) delete data[field];
  // NATS starts read-only each time: its own screen allows changes.
  if (engine === 'nats') data.write = false;
  // A field that is left empty stood for what was there before.
  const keep = kept && before ? before.secrets.filter((n) => !data[n] && !n.startsWith('ssh') && (engine === 'nats' ? natsSecretWanted(n, data) : n in data)) : [];
  if (before) keep.push(...before.secrets.filter((n) => ssh.includes(n)));
  if (engine === 'redis') return { engine, name: before?.name ?? `redis@${data.host}`, data: { ...(before?.data ?? {}), ...data }, keep, used: true };
  const name = engine === 'kafka' ? String(data.brokers) : natsName(data);
  return { engine, name: before?.name ?? name, data, keep, used: true };
}

function natsSecretWanted(name: string, data: Record<string, unknown>): boolean {
  if (name === 'cert' || name === 'key') return data.tls === true && data.noClientCert !== true;
  return data.login === (name === 'password' ? 'user' : name);
}

function natsName(d: Record<string, unknown>): string {
  return `${d.host}:${d.port}${d.domain ? ` / ${d.domain}` : ''}`;
}

/** What tells a kept connection from the others of the same name. */
export function keptDetail(k: KeptConnection): string {
  const at = place(k);
  return k.data.sshHost ? `${at} · via ${k.data.sshHost}` : at;
}

function place(k: KeptConnection): string {
  const d = k.data;
  switch (k.engine) {
    case 'postgres':
      return `${d.user}@${d.host}:${d.port}/${d.database}`;
    case 'redis':
      return `${d.username ? `${d.username}@` : ''}${d.host}:${d.port}/${d.db ?? 0}`;
    case 'kafka':
      return [d.username || 'no login', d.tls ? 'TLS' : '', d.manage ? 'changes allowed' : 'read only'].filter(Boolean).join(' · ');
    case 'nats':
      return [d.user || (d.login ? String(d.login) : 'no login'), d.tls ? 'TLS' : ''].filter(Boolean).join(' · ');
  }
}

export type PgConnect = ConnectPayload & KeptSecrets;

/** The request to connect to a data source. */
export function pgConnectPayload(ds: DataSourceConfig, kept: boolean): PgConnect {
  return {
    host: ds.host,
    port: Number(ds.port) || 5432,
    user: ds.user,
    password: ds.password,
    useCurrentPassword: Boolean(!ds.password && ds.useCurrentPassword),
    database: ds.database,
    sslMode: ds.sslMode || 'prefer',
    limits: ds.limits,
    ...sshPayload(ds),
    ...(kept && !ds.transient ? keptSecretsOf(ds) : {}),
  };
}
