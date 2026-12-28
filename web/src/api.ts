import type { HttpAnswer, HttpPayload } from './httpRequest';
import { cutExportMessage } from './exportOutcome.ts';
import type { KeepRequest, KeptConnection } from './keptSources';
import { keptSecretsOf } from './keptSources.ts';
import type { SavedWorkspace } from './savedWorkspace';
import type {
  ConsoleRef,
  ExportOutcome,
  ApiErrorInfo,
  CancelResponse,
  ConnectPayload,
  HealthResponse,
  KafkaConnectPayload,
  KafkaSession,
  NatsConnectPayload,
  NatsSession,
  PgActivity,
  PgBackend,
  PgSizes,
  MutateRequest,
  MutateResponse,
  QueryResponse,
  QueryStatus,
  RedisChannelsResponse,
  RedisCommandResponse,
  RedisConnectPayload,
  RedisDataSourceConfig,
  RedisDeleteByRegexPayload,
  RedisDeleteByRegexResponse,
  RedisInfoResponse,
  RedisKeyDetail,
  RedisKeysResponse,
  RedisMemoryPage,
  RedisMutateKeyPayload,
  RedisMonitorBatch,
  RedisPubSubBatch,
  RedisSessionResponse,
  RedisSlowLogResponse,
  SchemaResponse,
  SessionResponse,
  TableDDLResponse,
  TestConnectionResponse,
} from './types';
import { eventReader } from './pubSub.ts';
import { redisTlsOf } from './redisTls.ts';
import { askHostKey, sshPayload } from './ssh.ts';

let inMemoryAuthToken = '';

export function setAuthToken(token: string): void {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string {
  return inMemoryAuthToken;
}

export class ApiError extends Error {
  readonly status: number;
  readonly info: ApiErrorInfo;

  constructor(status: number, info: ApiErrorInfo) {
    super(info.message);
    this.name = 'ApiError';
    this.status = status;
    this.info = info;
  }
}

async function parseErrorResponse(resp: Response): Promise<ApiError> {
  const contentType = resp.headers.get('Content-Type') ?? '';
  const isJson = contentType.includes('application/json');
  let info: ApiErrorInfo = {
    code: resp.status === 401 ? 'UNAUTHORIZED' : 'INTERNAL_ERROR',
    message: `HTTP ${resp.status}`,
  };
  if (isJson) {
    try {
      const body = (await resp.json()) as { error?: ApiErrorInfo };
      if (body && body.error && body.error.message) {
        info = body.error;
      }
    } catch {
      // Keep fallback error info.
    }
  } else {
    try {
      const text = await resp.text();
      if (text.trim()) {
        info.message = text.trim();
      }
    } catch {
      // Keep fallback error info.
    }
  }
  return new ApiError(resp.status, info);
}

async function apiFetch<T>(relativePath: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (inMemoryAuthToken) {
    headers.set('X-Auth-Token', inMemoryAuthToken);
  }
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(relativePath, {
    ...init,
    headers,
    credentials: 'omit',
  });

  if (!resp.ok) {
    throw await parseErrorResponse(resp);
  }

  return (await resp.json()) as T;
}

function parseFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;\r\n]+)/i.exec(header);
  if (utf8Match && utf8Match[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const quotedMatch = /filename="([^"]+)"/i.exec(header);
  if (quotedMatch && quotedMatch[1]) return quotedMatch[1].trim();
  const bareMatch = /filename=([^;\r\n]+)/i.exec(header);
  if (bareMatch && bareMatch[1]) return bareMatch[1].trim();
  return fallback;
}

export function fetchHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>('./api/health');
}

export function fetchSession(): Promise<SessionResponse> {
  return apiFetch<SessionResponse>('./api/session');
}

export function connectSession(payload: ConnectPayload): Promise<SessionResponse> {
  return connectTo<SessionResponse>('./api/session/connect', payload);
}

export function testConnection(payload: ConnectPayload): Promise<TestConnectionResponse> {
  return connectTo<TestConnectionResponse>('./api/session/test', payload);
}

/** Sends a request to connect. For an SSH server that is not known, the user is asked, and it is sent again. */
async function connectTo<T>(path: string, payload: object): Promise<T> {
  const send = (body: object) => apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });
  try {
    return await send(payload);
  } catch (err) {
    const asked = err instanceof ApiError ? err.info.hostKey : undefined;
    if (!asked) throw err;
    if (!(await askHostKey(asked))) throw new Error(`Not connected: the key of the SSH server ${asked.host} was not accepted.`);
    return send({ ...payload, sshHostKey: asked.key });
  }
}

/** The connections kept on this computer, without their secrets. */
export function fetchKept(): Promise<{ connections: KeptConnection[]; problem?: string }> {
  return apiFetch('./api/keep');
}

export function putKept(id: string, request: KeepRequest): Promise<KeptConnection> {
  return apiFetch<KeptConnection>(`./api/keep/connections/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(request) });
}

export async function deleteKept(id: string): Promise<void> {
  await sendOnly(`./api/keep/connections/${encodeURIComponent(id)}`, 'DELETE');
}

export async function putTheme(theme: string): Promise<void> {
  await sendOnly('./api/keep/theme', 'PUT', { theme });
}

/** Ends datacc. */
export async function quitDatacc(): Promise<void> {
  await sendOnly('./api/app/quit', 'POST', {});
}

/** For answers without a body. */
async function sendOnly(path: string, method: string, body?: unknown): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (inMemoryAuthToken) headers['X-Auth-Token'] = inMemoryAuthToken;
  const resp = await fetch(path, { method, headers, credentials: 'omit', ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!resp.ok) throw await parseErrorResponse(resp);
}

export function fetchKafkaSession(): Promise<KafkaSession> {
  return apiFetch<KafkaSession>('./api/kafka/session');
}

export function connectKafka(payload: KafkaConnectPayload): Promise<KafkaSession> {
  return connectTo<KafkaSession>('./api/kafka/session/connect', payload);
}

/** The names for the search. A read of the screen may have both places at the server: then once more. */
export async function fetchKafkaTopics(): Promise<{ name: string; partitions: number }[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiFetch('./api/kafka/topics');
    } catch (err) {
      if (attempt >= 3 || !(err instanceof ApiError && err.status === 429)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
}

export async function fetchNatsStreams(): Promise<string[]> {
  return (await apiFetch<{ streams: string[] }>('./api/nats/streams')).streams;
}

export function fetchNatsSession(): Promise<NatsSession> {
  return apiFetch<NatsSession>('./api/nats/session');
}

export function connectNats(payload: NatsConnectPayload): Promise<NatsSession> {
  return connectTo<NatsSession>('./api/nats/session/connect', payload);
}

export function sendHttp(payload: HttpPayload, signal: AbortSignal): Promise<HttpAnswer> {
  return apiFetch<HttpAnswer>('./api/http/send', { method: 'POST', body: JSON.stringify(payload), signal });
}

export function fetchHttpStore(): Promise<unknown> {
  return apiFetch<unknown>('./api/http/store');
}

export async function saveHttpStore(store: unknown): Promise<void> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (inMemoryAuthToken) headers['X-Auth-Token'] = inMemoryAuthToken;
  const resp = await fetch('./api/http/store', { method: 'PUT', headers, credentials: 'omit', body: JSON.stringify(store) });
  if (!resp.ok) throw await parseErrorResponse(resp);
}

export function buildJdbcUrl(ds: { host: string; port: number; database: string }): string {
  const h = (ds.host || '127.0.0.1').trim();
  const p = ds.port || 5432;
  const db = (ds.database || 'postgres').trim();
  return `jdbc:postgresql://${h}:${p}/${db}`;
}

export function parseJdbcOrPgUrl(
  raw: string,
): Partial<{ host: string; port: number; database: string; user: string; password: string; sslMode: string }> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed
    .replace(/^jdbc:postgresql:\/\//i, 'http://')
    .replace(/^postgresql:\/\//i, 'http://')
    .replace(/^postgres:\/\//i, 'http://');
  if (!normalized.startsWith('http://')) return null;
  try {
    const u = new URL(normalized);
    const out: Partial<{ host: string; port: number; database: string; user: string; password: string; sslMode: string }> = {};
    if (u.hostname) out.host = u.hostname;
    if (u.port) {
      const p = Number(u.port);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) out.port = p;
    }
    const dbName = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    if (dbName) out.database = dbName;
    if (u.username) out.user = decodeURIComponent(u.username);
    if (u.password) out.password = decodeURIComponent(u.password);
    const ssl = u.searchParams.get('sslmode');
    if (ssl) out.sslMode = ssl;
    return out;
  } catch {
    return null;
  }
}

export function fetchSchema(includeSystem: boolean, database = ''): Promise<SchemaResponse> {
  const qs = new URLSearchParams({ includeSystem: String(includeSystem) });
  if (database) qs.set('database', database);
  return apiFetch<SchemaResponse>(`./api/schema?${qs.toString()}`);
}

export function fetchTableDDL(
  schema: string,
  table: string,
  database: string,
): Promise<TableDDLResponse> {
  const qs = new URLSearchParams({ schema, table });
  if (database) qs.set('database', database);
  return apiFetch<TableDDLResponse>(`./api/table/ddl?${qs.toString()}`);
}

export function executeQuery(
  sql: string,
  queryId: string,
  limit: number,
  database: string,
  consoleRef: ConsoleRef = {},
  offset = 0,
): Promise<QueryResponse> {
  return apiFetch<QueryResponse>('./api/query', {
    method: 'POST',
    body: JSON.stringify({ sql, queryId, limit, offset, database, ...consoleRef }),
  });
}

export function cancelQuery(queryId: string): Promise<CancelResponse> {
  return apiFetch<CancelResponse>(
    `./api/query/${encodeURIComponent(queryId)}/cancel`,
    { method: 'POST' },
  );
}

/** Tells whether a query runs yet or waits for others. */
export function fetchQueryStatus(queryId: string): Promise<QueryStatus> {
  return apiFetch<QueryStatus>(`./api/query/${encodeURIComponent(queryId)}`);
}

/** Ends a console's connection. Also sent while the page goes away. */
export function closeConsole(consoleId: string): void {
  const headers = new Headers();
  if (inMemoryAuthToken) headers.set('X-Auth-Token', inMemoryAuthToken);
  void fetch(`./api/console/${encodeURIComponent(consoleId)}/close`, {
    method: 'POST',
    headers,
    credentials: 'omit',
    keepalive: true,
  }).catch(() => {});
}

/** The browser keeps window.name over a reload of the page, and for no other window. */
const WINDOW_PREFIX = 'datacc:';
const workspaceId = () => (window.name.startsWith(WINDOW_PREFIX) ? window.name.slice(WINDOW_PREFIX.length) : '');
const workspacePath = () => `./api/workspace?window=${encodeURIComponent(workspaceId())}`;

/** The tabs this window had before a reload, or those of the window that was closed last. */
export async function openWorkspace(): Promise<unknown> {
  const { window: id, workspace } = await apiFetch<{ window: string; workspace: unknown }>(workspacePath(), {
    method: 'POST',
  });
  window.name = WINDOW_PREFIX + id;
  return workspace;
}

/** Leaves the tabs for a reload, or the next window. Sent while the page goes away. */
export function closeWorkspace(): void {
  const headers = new Headers();
  if (inMemoryAuthToken) headers.set('X-Auth-Token', inMemoryAuthToken);
  void fetch(workspacePath(), { method: 'DELETE', headers, credentials: 'omit', keepalive: true }).catch(() => {});
}

/** Also sent while the page goes away. */
export function putWorkspace(workspace: SavedWorkspace): void {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (inMemoryAuthToken) headers.set('X-Auth-Token', inMemoryAuthToken);
  const body = JSON.stringify(workspace);
  void fetch(workspacePath(), {
    method: 'PUT',
    headers,
    body,
    credentials: 'omit',
    keepalive: body.length < 20_000, // browsers refuse more than 64 KB
  }).catch(() => {});
}

export function mutateData(payload: MutateRequest): Promise<MutateResponse> {
  return apiFetch<MutateResponse>('./api/data/mutate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** The formats in which the server writes all rows of a query. */
export type ServerFormat = 'csv' | 'json' | 'xlsx';

export async function exportQueryBlob(payload: ConsoleRef & {
  sql: string;
  format: ServerFormat;
  limit?: number;
  filename?: string;
  database: string;
}): Promise<{ blob: Blob; filename: string; outcome?: ExportOutcome }> {
  const queryId = generateQueryId();
  const outcomeOf = () => fetchQueryStatus(queryId).then((s) => s.export, () => undefined);
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (inMemoryAuthToken) {
    headers.set('X-Auth-Token', inMemoryAuthToken);
  }
  let resp: Response;
  try {
    resp = await fetch('./api/export', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...payload, queryId }),
      credentials: 'omit',
    });
  } catch {
    throw new Error(cutExportMessage(await outcomeOf()));
  }
  if (!resp.ok) {
    throw await parseErrorResponse(resp);
  }
  const fallback = `${payload.filename || 'export'}.${payload.format}`;
  const filename = parseFilenameFromDisposition(resp.headers.get('Content-Disposition'), fallback);
  let blob: Blob;
  try {
    blob = await resp.blob();
  } catch {
    throw new Error(cutExportMessage(await outcomeOf()));
  }
  const outcome = await outcomeOf();
  if (outcome?.error) throw new Error(cutExportMessage(outcome));
  return { blob, filename, outcome };
}

/** Makes an Excel file of rows. `cut` is how many texts were too long for a cell. */
export async function fetchXlsx(columns: { name: string; type: string }[], rows: unknown[][]): Promise<{ blob: Blob; cut: number }> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (inMemoryAuthToken) headers.set('X-Auth-Token', inMemoryAuthToken);
  const resp = await fetch('./api/xlsx', { method: 'POST', headers, body: JSON.stringify({ columns, rows }), credentials: 'omit' });
  if (!resp.ok) throw await parseErrorResponse(resp);
  return { blob: await resp.blob(), cut: Number(resp.headers.get('X-Cut-Cells')) || 0 };
}

/** Copies rows (see copyCsv) into a table, made first if `createSql` is given. All go in or none. */
export function importRows(
  target: { database: string; schema: string; table: string; columns: string[]; createSql?: string },
  csv: string[],
): Promise<{ rows: number; durationMs: number }> {
  return apiFetch('./api/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Blob([`${JSON.stringify(target)}\n`, ...csv]),
  });
}

/**
 * Generates an RFC 4122 UUIDv4 safely even in non-secure HTTP iframe contexts
 * where crypto.randomUUID may not be exposed.
 */
export function generateQueryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const redisWindowId = generateQueryId();
let redisDb: number | null = null;

/** This window's Redis requests are for the session's logical database from now on. Other windows keep theirs. */
function keepDbOf(session: RedisSessionResponse): RedisSessionResponse {
  redisDb = session.db;
  return session;
}

function redisFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Window-Id', redisWindowId);
  if (redisDb !== null) headers.set('X-Redis-DB', String(redisDb));
  return apiFetch<T>(path, { ...init, headers });
}

/* Faz 3: Redis API helpers (strictly relative ./api/... paths, cookie-less X-Auth-Token) */
export function fetchRedisSession(): Promise<RedisSessionResponse> {
  return apiFetch<RedisSessionResponse>('./api/redis/session');
}

export function connectRedisSession(payload: RedisConnectPayload): Promise<RedisSessionResponse> {
  return connectTo<RedisSessionResponse>('./api/redis/session/connect', payload).then(keepDbOf);
}

export function testRedisConnection(payload: RedisConnectPayload): Promise<TestConnectionResponse> {
  return connectTo<TestConnectionResponse>('./api/redis/session/test', payload);
}

export function deleteRedisKeysByRegex(
  payload: RedisDeleteByRegexPayload,
): Promise<RedisDeleteByRegexResponse> {
  return redisFetch<RedisDeleteByRegexResponse>('./api/redis/keys/delete-regex', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** The connect request of a data source. kept: with the secrets that are kept for it. */
export function redisConnectPayload(ds: RedisDataSourceConfig, kept = false): RedisConnectPayload {
  return {
    host: ds.host,
    port: Number(ds.port) || 6379,
    username: ds.username || '',
    password: ds.password,
    useCurrentPassword: Boolean(!ds.password && ds.useCurrentPassword),
    db: Number(ds.db) || 0,
    tls: Boolean(ds.tls),
    ...(ds.tls ? redisTlsOf(ds) : {}),
    ...sshPayload(ds),
    ...(kept && !ds.transient ? keptSecretsOf(ds) : {}),
  };
}

export function buildRedisUrl(ds: {
  host: string;
  port: number;
  username?: string;
  db: number;
  tls?: boolean;
}): string {
  const scheme = ds.tls ? 'rediss' : 'redis';
  const auth = ds.username ? `${encodeURIComponent(ds.username)}@` : '';
  const h = (ds.host || '127.0.0.1').trim();
  const p = ds.port || 6379;
  const db = ds.db ?? 0;
  return `${scheme}://${auth}${h}:${p}/${db}`;
}

export function parseRedisUrl(
  raw: string,
): Partial<{ host: string; port: number; username: string; password: string; db: number; tls: boolean }> | null {
  const trimmed = raw.trim();
  if (!/^rediss?:\/\//i.test(trimmed)) return null;
  const tls = /^rediss:\/\//i.test(trimmed);
  const normalized = trimmed.replace(/^rediss?:\/\//i, 'http://');
  try {
    const u = new URL(normalized);
    const out: Partial<{ host: string; port: number; username: string; password: string; db: number; tls: boolean }> = { tls };
    if (u.hostname) out.host = u.hostname;
    if (u.port) {
      const p = Number(u.port);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) out.port = p;
    }
    if (u.username) out.username = decodeURIComponent(u.username);
    if (u.password) out.password = decodeURIComponent(u.password);
    const dbStr = u.pathname.replace(/^\/+/, '');
    if (dbStr !== '') {
      const dbNum = Number.parseInt(dbStr, 10);
      if (Number.isInteger(dbNum) && dbNum >= 0 && dbNum <= 255) out.db = dbNum;
    }
    return out;
  } catch {
    return null;
  }
}

export function selectRedisDB(db: number): Promise<RedisSessionResponse> {
  return apiFetch<RedisSessionResponse>('./api/redis/db', {
    method: 'POST',
    body: JSON.stringify({ db }),
  }).then(keepDbOf);
}

export function scanRedisKeys(
  pattern = '*',
  cursor = '0',
  count = 200,
): Promise<RedisKeysResponse> {
  const qs = new URLSearchParams({ pattern: pattern || '*', cursor: cursor || '0', count: String(count) });
  return redisFetch<RedisKeysResponse>(`./api/redis/keys?${qs.toString()}`);
}

/** Keys with the text in their names, a part of the keys at a time (SPEC 5.8). */
export function findRedisKeys(text: string, cursor: string, signal: AbortSignal): Promise<RedisKeysResponse> {
  return redisFetch<RedisKeysResponse>(`./api/redis/find?${new URLSearchParams({ text, cursor }).toString()}`, { signal });
}

export function fetchRedisKey(key: string): Promise<RedisKeyDetail> {
  const qs = new URLSearchParams({ key });
  return redisFetch<RedisKeyDetail>(`./api/redis/key?${qs.toString()}`);
}

export function mutateRedisKey(payload: RedisMutateKeyPayload): Promise<RedisKeyDetail> {
  return redisFetch<RedisKeyDetail>('./api/redis/key', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteRedisKey(key: string): Promise<{ deleted: number }> {
  const qs = new URLSearchParams({ key });
  return redisFetch<{ deleted: number }>(`./api/redis/key?${qs.toString()}`, {
    method: 'DELETE',
  });
}

export function executeRedisCommand(command: string): Promise<RedisCommandResponse> {
  return redisFetch<RedisCommandResponse>('./api/redis/command', {
    method: 'POST',
    body: JSON.stringify({ command }),
  });
}

export function fetchRedisInfo(): Promise<RedisInfoResponse> {
  return redisFetch<RedisInfoResponse>('./api/redis/info');
}

/** The next page of the memory analysis. The server makes it wait so that Redis is not kept busy. */
export function fetchRedisMemory(pattern: string, cursor: string, signal: AbortSignal): Promise<RedisMemoryPage> {
  const qs = new URLSearchParams({ pattern, cursor });
  return redisFetch<RedisMemoryPage>(`./api/redis/memory?${qs.toString()}`, { signal });
}

/** Listens until the signal, and passes on what arrives. The first batch, an empty one, says that it began. */
export function subscribeRedis(
  names: { channels: string[]; patterns: string[] },
  signal: AbortSignal,
  onBatch: (batch: RedisPubSubBatch) => void,
): Promise<void> {
  return readEvents('./api/redis/pubsub/subscribe', names, signal, onBatch);
}

/** Watches the commands that Redis runs, for so many seconds. The first batch says that it began. */
export function monitorRedis(seconds: number, signal: AbortSignal, onBatch: (batch: RedisMonitorBatch) => void): Promise<void> {
  return readEvents('./api/redis/monitor', { seconds }, signal, onBatch);
}

async function readEvents<T>(path: string, body: unknown, signal: AbortSignal, onEvent: (event: T) => void): Promise<void> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (inMemoryAuthToken) headers.set('X-Auth-Token', inMemoryAuthToken);
  const resp = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    credentials: 'omit',
    signal,
  });
  if (!resp.ok || !resp.body) throw await parseErrorResponse(resp);
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  const events = eventReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    for (const data of events(decoder.decode(value, { stream: true }))) {
      const event = JSON.parse(data) as T & { error?: ApiErrorInfo };
      if (event.error) throw new ApiError(resp.status, event.error);
      onEvent(event);
    }
  }
}

export function publishRedisMessage(channel: string, message: string): Promise<{ receivers: number }> {
  return redisFetch<{ receivers: number }>('./api/redis/pubsub/publish', {
    method: 'POST',
    body: JSON.stringify({ channel, message }),
  });
}

export function fetchRedisChannels(): Promise<RedisChannelsResponse> {
  return redisFetch<RedisChannelsResponse>('./api/redis/pubsub/channels');
}

export function fetchRedisSlowLog(): Promise<RedisSlowLogResponse> {
  return redisFetch<RedisSlowLogResponse>('./api/redis/slowlog');
}

export function clearRedisSlowLog(): Promise<RedisSlowLogResponse> {
  return redisFetch<RedisSlowLogResponse>('./api/redis/slowlog', { method: 'DELETE' });
}

export function setRedisSlowLogThreshold(slowerThanUs: number): Promise<RedisSlowLogResponse> {
  return redisFetch<RedisSlowLogResponse>('./api/redis/slowlog', {
    method: 'PUT',
    body: JSON.stringify({ slowerThanUs }),
  });
}

export function fetchPgActivity(signal?: AbortSignal): Promise<PgActivity> {
  return apiFetch('./api/activity', { signal });
}

/** Stops the query of a connection, or ends the connection. False if what was shown is already over. */
export async function stopPgBackend(b: PgBackend, how: 'cancel' | 'terminate'): Promise<boolean> {
  const { pid, started, queryStarted } = b;
  const res = await apiFetch<{ stopped: boolean }>('./api/activity/stop', { method: 'POST', body: JSON.stringify({ pid, started, queryStarted, how }) });
  return res.stopped;
}

export function fetchPgSizes(database: string): Promise<PgSizes> {
  return apiFetch(`./api/sizes?database=${encodeURIComponent(database)}`);
}
