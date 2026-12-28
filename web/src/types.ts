import type { ResultTab } from './resultTabs';

export type ThemeMode = 'dark' | 'light';
export type EngineMode = 'postgres' | 'redis' | 'kafka' | 'nats';
/** What can be in view: a connection's screen, or the API client, which needs none. */
export type ScreenMode = EngineMode | 'http';

/** GET /api/kafka/session: no password, no certificate. */
export interface KafkaSession extends SshFields {
  connected: boolean;
  autoConnected: boolean;
  brokers: string;
  tls: boolean;
  customCa: boolean;
  clientCert: boolean;
  mechanism: string;
  username: string;
  registry: string;
  registryUser: string;
  manage: boolean;
}

/** The fields of the Kafka connection form. */
export interface KafkaFields {
  brokers: string;
  security: 'plain' | 'tls' | 'mtls';
  ca: string;
  cert: string;
  key: string;
  mechanism: string;
  username: string;
  password: string;
  registry: string;
  registryUser: string;
  registryPassword: string;
  registryCa: string;
  manage: boolean;
  /** Take what is left empty from the connection before. */
  keep: boolean;
}

export interface KafkaConnectPayload extends SshFields {
  brokers: string;
  tls: boolean;
  ca?: string;
  cert?: string;
  key?: string;
  noClientCert?: boolean;
  mechanism?: string;
  username?: string;
  password?: string;
  registry?: string;
  registryUser?: string;
  registryPassword?: string;
  registryCa?: string;
  manage: boolean;
  /** Passwords and certificates left empty stay as they are, for the same brokers and user. */
  keepSecrets: boolean;
}

/** GET /api/nats/session: no secret. */
export interface NatsSession extends SshFields {
  connected: boolean;
  autoConnected: boolean;
  host: string;
  port: number;
  domain: string;
  tls: boolean;
  first: boolean;
  customCa: boolean;
  clientCert: boolean;
  login: NatsLogin;
  user: string;
  write: boolean;
}

export type NatsLogin = '' | 'user' | 'token' | 'creds';

/** The fields of the NATS connection form. */
export interface NatsFields {
  host: string;
  port: string;
  domain: string;
  login: NatsLogin;
  user: string;
  password: string;
  token: string;
  creds: string;
  tls: boolean;
  first: boolean;
  ca: string;
  cert: string;
  key: string;
  write: boolean;
  /** Take what is left empty from the connection before. */
  keep: boolean;
}

export interface NatsConnectPayload extends SshFields {
  host: string;
  port: number;
  domain: string;
  login: NatsLogin;
  user?: string;
  password?: string;
  token?: string;
  creds?: string;
  tls: boolean;
  first?: boolean;
  ca?: string;
  cert?: string;
  key?: string;
  write: boolean;
  /** Secrets left empty stay as they are, for the same server and user. */
  keepSecrets: boolean;
}

export interface NatsEndpoint {
  host: string;
  port: number;
  domain: string;
  tls: boolean;
  first: boolean;
}

/** Transaction state of a console's connection. */
export type TxStatus = 'idle' | 'active' | 'failed';

/** Names the console a request runs in; see SPEC.md 5.4. */
export interface ConsoleRef {
  consoleId?: string;
  inTransaction?: boolean;
  manualTx?: boolean;
}

/** An SSH server to connect through; none without sshHost. A session has no secret in it. */
export interface SshFields {
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuth?: 'password' | 'key';
  sshPassword?: string;
  sshKey?: string;
  sshPassphrase?: string;
  /** The server fills in the secrets that are missing from an earlier connection. */
  useCurrentSsh?: boolean;
}

/** The key of an SSH server that the user has to look at. */
export interface SshHostKey {
  host: string;
  key: string;
  /** The one it had until now. */
  before?: string;
}

export interface ApiErrorInfo {
  hostKey?: SshHostKey;
  txStatus?: TxStatus;
  code: string;
  message: string;
  sqlState?: string;
  detail?: string;
  hint?: string;
  position?: number;
  conflict?: RedisConflict;
}

export interface HealthResponse {
  status: string;
  dbConnected: boolean;
  autoConnected: boolean;
  redisConnected?: boolean;
  redisAutoConnected?: boolean;
  authRequired: boolean;
  defaultTheme: ThemeMode;
}

export interface SessionResponse extends SshFields {
  connected: boolean;
  autoConnected: boolean;
  defaultTheme: ThemeMode;
  /** The screen to open with (DEFAULT_ENGINE). */
  defaultEngine?: ScreenMode;
  /** Whether the API client may be used (HTTP_CLIENT). */
  httpClient?: boolean;
  /** Connections, tabs and requests are kept on this computer (see kept.ts). */
  keeps?: boolean;
  /** The page may end datacc. */
  canQuit?: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  sslMode: string;
  serverVersion: string;
  limits: ConnectionLimits;
}

/** How much of the server datacc may take; 0 turns a time limit off. */
export interface ConnectionLimits {
  statementTimeoutSec: number;
  lockTimeoutSec: number;
  idleTxTimeoutSec: number;
  maxConnections: number;
  maxQueries: number;
  readOnly: boolean;
  /** Stop or slow down what makes the transactions of others pile up. */
  giveWay: boolean;
  /** A server that others depend on: heavy statements ask first. */
  live: boolean;
}

export interface QueryStatus {
  state: 'queued' | 'running' | 'done' | 'unknown';
  /** In the queue, from 1. */
  position?: number;
  /** How an export ended. */
  export?: ExportOutcome;
}

export interface ExportOutcome {
  rows: number;
  /** There were more rows than an export takes. */
  truncated: boolean;
  error?: string;
  /** Texts that were too long for a cell of Excel. */
  cutCells?: number;
}

export interface ConnectPayload extends SshFields {
  host: string;
  port: number;
  user: string;
  password: string;
  useCurrentPassword?: boolean;
  database: string;
  sslMode: string;
  /** Left out: the server's defaults. */
  limits?: ConnectionLimits;
}

export interface TestConnectionResponse {
  ok: boolean;
  serverVersion?: string;
  durationMs: number;
}

export type DataSourceColor = 'none' | 'rose' | 'amber' | 'emerald' | 'sky' | 'violet';

export interface DataSourceConfig extends SshFields {
  id: string;
  name: string;
  comment?: string;
  color: DataSourceColor;
  host: string;
  port: number;
  user: string;
  password: string;
  useCurrentPassword?: boolean;
  database: string;
  sslMode: string;
  connectionType?: 'default' | 'url';
  limits?: ConnectionLimits;
  serverVersion?: string;
  isAuto?: boolean;
  /** Whether its password is kept on this computer; left out: yes. Only where connections are kept. */
  savePassword?: boolean;
  /** Not kept: it is gone with datacc. */
  transient?: boolean;
  /** The kept data source this one was copied from, whose secrets it has. */
  secretsFrom?: string;
  /** When it was connected to, by this page. */
  usedAt?: number;
}

export interface SchemaResponse {
  database: string;
  serverVersion: string;
  totalDatabases?: number;
  databases?: DatabaseInfo[];
  schemas: SchemaInfo[];
}

export interface DatabaseInfo {
  name: string;
  /** false: it takes no connections, or the user may not open one */
  connectable: boolean;
}

/** The schema of a database other than the connected one, loaded when it is first opened. */
export interface DatabaseSchemaState {
  schema: SchemaResponse | null;
  loading: boolean;
  error: string | null;
}

export interface SequenceInfo {
  name: string;
  dataType?: string;
}

/** A function, procedure or aggregate; `oid` tells overloads apart. */
export interface RoutineInfo {
  oid: number;
  name: string;
  kind: 'function' | 'procedure' | 'aggregate';
  arguments: string;
  returns?: string;
}

export interface TypeObject {
  name: string;
  kind: 'enum' | 'domain' | 'range' | 'composite';
  definition: string;
}

export interface TriggerInfo {
  name: string;
  enabled: boolean;
  definition: string;
}

export interface KeyInfo {
  name: string;
  type: 'primary' | 'unique' | 'foreign';
  columns: string[];
  definition: string;
  /** What a foreign key points to; the columns match the key's in order. */
  references?: { schema: string; table: string; columns: string[] };
}

export interface SchemaInfo {
  name: string;
  isSystem: boolean;
  tables: TableInfo[];
  sequences?: SequenceInfo[];
  routines?: RoutineInfo[];
  types?: TypeObject[];
}

export type RelationKind = 'table' | 'view' | 'matview' | 'foreign_table';

export interface TableInfo {
  name: string;
  kind: RelationKind;
  estimatedRows: number | null;
  primaryKey: string[];
  columns: ColumnInfo[];
  keys?: KeyInfo[];
  indexes: IndexInfo[];
  triggers?: TriggerInfo[];
  /** Somebody holds or waits for an exclusive lock: column defaults and index definitions could not be read. */
  locked?: boolean;
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
  isPrimaryKey: boolean;
}

export interface IndexInfo {
  name: string;
  primary: boolean;
  unique: boolean;
  method: string;
  columns: string[];
  definition: string;
}

export interface QueryColumn {
  name: string;
  dataType: string;
  typeOid: number;
  editable: boolean;
  /** The table column behind it; `table` is an index in the result's tables. */
  source?: { table: number; column: string };
  /** The name the server gave it, where `name` was changed to be unique. */
  label?: string;
}

export interface TableColumnMeta {
  name: string;
  type: string;
  nullable: boolean;
  hasDefault: boolean;
  default: string | null;
  isPrimaryKey: boolean;
}

export interface ResultTableMeta {
  schema: string;
  name: string;
  editable: boolean;
  readOnlyReason: string | null;
  primaryKey: string[];
  columns: TableColumnMeta[];
  foreignKeys: TableRelation[];
  referencedBy: TableRelation[];
}

/** A foreign key seen from one of its tables: `columns` are that table's, the rest the other's. */
export interface TableRelation {
  name: string;
  columns: string[];
  schema: string;
  table: string;
  otherColumns: string[];
}

/** What one statement returned. */
export interface ResultSet {
  columns: QueryColumn[];
  table: ResultTableMeta | null;
  /** The tables of a join, where `table` is null. */
  tables?: ResultTableMeta[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  /** The rows end because the result was too large, not because of the limit. */
  sizeCapped?: boolean;
  commandTag: string;
  affectedRows: number | null;
}

/** The first statement's result, with those of the statements after it. */
export interface QueryResponse extends ResultSet {
  queryId: string;
  moreResults?: ResultSet[];
  limit: number;
  durationMs: number;
  notices: string[];
  txStatus?: TxStatus;
}

export interface CancelResponse {
  queryId: string;
  cancelled: boolean;
}

export interface InsertRow {
  values: Record<string, unknown>;
}

export interface UpdateRow {
  pk: Record<string, unknown>;
  changes: Record<string, unknown>;
  /** Columns to set to their DEFAULT. */
  defaults?: string[];
}

export interface DeleteRow {
  pk: Record<string, unknown>;
}

export interface MutateRequest extends ConsoleRef {
  database: string;
  schema: string;
  table: string;
  inserts: InsertRow[];
  updates: UpdateRow[];
  deletes: DeleteRow[];
  /** Changes of other tables, made in the same transaction. */
  also?: TableChanges[];
}

export type TableChanges = Pick<MutateRequest, 'schema' | 'table' | 'inserts' | 'updates' | 'deletes'>;

export interface MutateResponse {
  inserted: number;
  updated: number;
  deleted: number;
  durationMs: number;
}

export interface PendingInsertRow {
  tempId: string;
  /** Key absent => DEFAULT; value null => SQL NULL; value "" => empty string */
  values: Record<string, unknown>;
}

/** In `updates`, a column whose value is undefined is set to its DEFAULT. */
export interface PendingChanges {
  inserts: PendingInsertRow[];
  /** original rowIndex -> colName -> new value */
  updates: Record<number, Record<string, unknown>>;
  /** original rowIndex -> true */
  deletes: Record<number, boolean>;
}

export interface ConsoleTab {
  id: string;
  /** Stands first and stays when others are closed. */
  pinned?: boolean;
  kind: 'console' | 'table';
  viewMode?: 'data' | 'ddl';
  title: string;
  /** The database the tab runs in; '' is the connected one. */
  database: string;
  sql: string;
  executedSql: string;
  sourceTablePreview: { schema: string; table: string } | null;
  whereClause?: string;
  orderByClause?: string;
  totalRowCount?: number | null;
  countingRows?: boolean;
  ddlData?: TableDDLResponse | null;
  ddlLoading?: boolean;
  ddlError?: string | null;
  activeSchema?: string;
  running: boolean;
  cancelling: boolean;
  activeQueryId: string | null;
  startedAt: number | null;
  /** While the query waits for others to end: its place, from 1. */
  queuePosition?: number;
  elapsedMs: number;
  /** The result shown: one of `results`. */
  result: QueryResponse | null;
  results: ResultTab[];
  activeResult: number;
  error: ApiErrorInfo | null;
  /** The SQL that failed and where it stood in the editor, for marking the error there. */
  failedRun: { sql: string; from: number } | null;
  limit: number;
  page?: number;
  pendingChanges: PendingChanges;
  txStatus: TxStatus;
  /** Transactions are ended by the user, not after each run. */
  manualTx: boolean;
  applying: boolean;
  mutateError: ApiErrorInfo | null;
  applyNotice: string | null;
}

export interface TableDDLResponse {
  schema: string;
  table: string;
  kind: string;
  ddl: string;
}

export interface QueryHistoryEntry {
  id: string;
  sql: string;
  executedAt: number;
  durationMs: number;
  rowCount: number | null;
  status: 'ok' | 'error' | 'cancelled';
  errorMessage?: string;
}

/* Faz 3: Redis types */
export type RedisKeyType = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream' | 'none' | 'unknown';

export interface RedisSessionResponse extends SshFields {
  connected: boolean;
  autoConnected: boolean;
  host: string;
  port: number;
  db: number;
  username: string;
  tls: boolean;
  tlsServerName?: string;
  tlsCustomCa?: boolean;
  tlsClientCert?: boolean;
  serverVersion: string;
  dbSize: number;
  usedMemoryHuman: string;
  databases: number;
}

/** Certificates of a TLS connection, as PEM texts. */
export interface RedisTlsFields {
  tlsCa?: string;
  tlsCert?: string;
  tlsKey?: string;
  tlsServerName?: string;
  /** The server fills in the texts that are missing from an earlier connection. */
  useCurrentTls?: boolean;
}

export interface RedisConnectPayload extends RedisTlsFields, SshFields {
  host: string;
  port: number;
  username: string;
  password: string;
  useCurrentPassword?: boolean;
  db: number;
  tls: boolean;
}

export interface RedisDataSourceConfig extends RedisTlsFields, SshFields {
  id: string;
  name: string;
  comment?: string;
  color: DataSourceColor;
  host: string;
  port: number;
  username: string;
  password: string;
  useCurrentPassword?: boolean;
  db: number;
  tls: boolean;
  serverVersion?: string;
  isAuto?: boolean;
  /** Whether its password is kept on this computer; left out: yes. Only where connections are kept. */
  savePassword?: boolean;
  /** Not kept: it is gone with datacc. */
  transient?: boolean;
  /** The kept data source this one was copied from, whose secrets it has. */
  secretsFrom?: string;
  /** When it was connected to, by this page. */
  usedAt?: number;
}

export interface RedisDeleteByRegexPayload {
  regex: string;
  scanPattern?: string;
  caseInsensitive?: boolean;
  dryRun: boolean;
  maxKeys?: number;
}

export interface RedisDeleteByRegexResponse {
  regex: string;
  scanPattern: string;
  dryRun: boolean;
  scannedCount: number;
  matchedCount: number;
  deletedCount: number;
  truncated: boolean;
  sampleKeys: RedisKeySummary[];
  dbSize: number;
  durationMs: number;
}

export interface RedisKeySummary {
  key: string;
  type: RedisKeyType;
  ttl: number;
}

export interface RedisKeysResponse {
  cursor: string;
  hasMore: boolean;
  db: number;
  dbSize: number;
  /** Keys that were looked at, about: those that do not match too. */
  scanned: number;
  keys: RedisKeySummary[];
}

export interface RedisHashEntry {
  field: string;
  value: string;
}

export interface RedisListEntry {
  index: number;
  value: string;
}

export interface RedisZSetEntry {
  member: string;
  score: string;
}

export interface RedisStreamEntry {
  id: string;
  fields: Record<string, string>;
}

export interface RedisKeyDetail {
  key: string;
  type: RedisKeyType;
  ttl: number;
  encoding: string;
  size: number;
  truncated: boolean;
  stringValue?: string;
  isBinary?: boolean;
  hashEntries?: RedisHashEntry[];
  listEntries?: RedisListEntry[];
  setMembers?: string[];
  zsetEntries?: RedisZSetEntry[];
  streamEntries?: RedisStreamEntry[];
}

/** What the user saw before a change; see SPEC.md 5.8. */
export interface RedisExpected {
  type: string;
  value?: string;
  absent?: boolean;
}

/** Why a change was not written. */
export interface RedisConflict {
  reason: 'key_gone' | 'key_exists' | 'type' | 'changed' | 'element_gone' | 'element_exists' | 'busy';
  /** The value that is there now, if it can be shown. */
  current?: string;
}

export interface RedisMutateKeyPayload {
  key: string;
  type?: string;
  ttl?: number;
  op:
    | 'set'
    | 'set_ttl'
    | 'rename'
    | 'hset'
    | 'hdel'
    | 'rpush'
    | 'lpush'
    | 'lset'
    | 'lrem_index'
    | 'sadd'
    | 'srem'
    | 'zadd'
    | 'zrem'
    | 'xadd'
    | 'xdel';
  value?: string;
  field?: string;
  newKey?: string;
  index?: number;
  score?: string;
  members?: string[];
  hashEntries?: RedisHashEntry[];
  zsetEntries?: RedisZSetEntry[];
  listItems?: string[];
  expected?: RedisExpected;
}

export interface RedisCommandResponse {
  args: string[];
  resultType: string;
  result: unknown;
  formatted: string;
  durationMs: number;
  /** The logical database the console is on now. */
  db: number;
}

export interface RedisSlowLogEntry {
  id: number;
  /** Unix seconds. */
  time: number;
  durationUs: number;
  args: string[];
  client?: string;
  clientName?: string;
}

export interface RedisSlowLogResponse {
  entries: RedisSlowLogEntry[];
  total: number;
  /** Null if the server does not tell. Below 0 nothing is logged. */
  slowerThanUs: number | null;
  maxLen: number | null;
}

export interface RedisKeyMemory {
  key: string;
  type: RedisKeyType;
  ttl: number;
  bytes: number;
}

export interface RedisServerMemory {
  used: number;
  peak: number;
  rss: number;
  /** 0 means no limit. */
  max: number;
  policy: string;
  fragmentation: number;
}

export interface RedisMemoryPage {
  /** "0" after the last page. */
  cursor: string;
  dbSize: number;
  scanned: number;
  keys: RedisKeyMemory[];
  server?: RedisServerMemory;
}

export interface RedisPubSubMessage {
  /** When it arrived, in Unix milliseconds. */
  time: number;
  channel: string;
  pattern?: string;
  message: string;
  size: number;
  truncated?: boolean;
  /** The message is in hexadecimal. */
  binary?: boolean;
}

export interface RedisPubSubBatch {
  messages: RedisPubSubMessage[];
  dropped?: number;
}

export interface RedisMonitorCommand {
  /** Unix milliseconds, by the clock of Redis. */
  time: number;
  db: number;
  /** Its address, or "lua" for a script. */
  client: string;
  /** In capitals. */
  name: string;
  args: string;
  truncated?: boolean;
}

export interface RedisMonitorBatch {
  commands: RedisMonitorCommand[];
  dropped?: number;
  /** The time is over. */
  done?: boolean;
}

export interface RedisChannelsResponse {
  channels: Array<{ name: string; subscribers: number }>;
  total: number;
  patterns: number;
}

export interface RedisInfoResponse {
  sections: Record<string, Record<string, string>>;
  raw: string;
}

/** A connection to PostgreSQL, or a cleaning process of the server. */
export interface PgBackend {
  pid: number;
  /** With these two the server tells a later connection or query from the one shown. */
  started: number | null;
  queryStarted: number | null;
  user: string;
  database: string;
  app: string;
  client: string;
  kind: 'client' | 'autovacuum';
  state: string;
  waitType?: string;
  wait?: string;
  query: string;
  queryCut?: boolean;
  hidden?: boolean;
  queryMs: number | null;
  txMs: number | null;
  stateMs: number | null;
  /** 0 is a prepared transaction. */
  blockedBy?: number[];
  lockMode?: string;
  lockOn?: string;
  lockRow?: boolean;
  mayStop: boolean;
}

export interface PgActivity {
  user: string;
  hidden: number;
  connections: number;
  maxConnections: number;
  prepared: number;
  backends: PgBackend[];
}

export interface PgTableSize {
  schema: string;
  name: string;
  kind: 'table' | 'matview';
  partitionOf?: string;
  /** An estimate; -1 if the server has none. */
  rows: number;
  deadRows: number;
  totalBytes: number;
  tableBytes: number;
  toastBytes: number;
  indexBytes: number;
  seqScans: number;
  indexScans: number;
  vacuumed: string | null;
  estimated?: boolean;
}

export interface PgIndexSize {
  schema: string;
  table: string;
  name: string;
  /** Empty while the table is locked. */
  definition: string;
  bytes: number;
  scans: number;
  /** Why it is needed even if no query reads it. */
  needed?: 'primary' | 'unique' | 'constraint' | 'replica' | 'partition';
  invalid?: boolean;
  estimated?: boolean;
}

export interface PgSizes {
  database: string;
  bytes: number;
  countedSince: string | null;
  replica: boolean;
  tables: PgTableSize[];
  indexes: PgIndexSize[];
}
