export type ThemeMode = 'dark' | 'light';

export interface ApiErrorInfo {
  code: string;
  message: string;
  sqlState?: string;
  detail?: string;
  hint?: string;
  position?: number;
}

export interface HealthResponse {
  status: string;
  dbConnected: boolean;
  autoConnected: boolean;
  authRequired: boolean;
  defaultTheme: ThemeMode;
}

export interface SessionResponse {
  connected: boolean;
  autoConnected: boolean;
  defaultTheme: ThemeMode;
  host: string;
  port: number;
  database: string;
  user: string;
  sslMode: string;
  serverVersion: string;
}

export interface ConnectPayload {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  sslMode: string;
}

export interface SchemaResponse {
  database: string;
  serverVersion: string;
  schemas: SchemaInfo[];
}

export interface SchemaInfo {
  name: string;
  isSystem: boolean;
  tables: TableInfo[];
}

export type RelationKind = 'table' | 'view' | 'matview' | 'foreign_table';

export interface TableInfo {
  name: string;
  kind: RelationKind;
  estimatedRows: number | null;
  primaryKey: string[];
  columns: ColumnInfo[];
  indexes: IndexInfo[];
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
}

export interface QueryResponse {
  queryId: string;
  columns: QueryColumn[];
  table: ResultTableMeta | null;
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  limit: number;
  commandTag: string;
  affectedRows: number | null;
  durationMs: number;
  notices: string[];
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
}

export interface DeleteRow {
  pk: Record<string, unknown>;
}

export interface MutateRequest {
  schema: string;
  table: string;
  inserts: InsertRow[];
  updates: UpdateRow[];
  deletes: DeleteRow[];
}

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

export interface PendingChanges {
  inserts: PendingInsertRow[];
  /** original rowIndex -> colName -> new value */
  updates: Record<number, Record<string, unknown>>;
  /** original rowIndex -> true */
  deletes: Record<number, boolean>;
}

export interface ConsoleTab {
  id: string;
  title: string;
  sql: string;
  executedSql: string;
  sourceTablePreview: { schema: string; table: string } | null;
  running: boolean;
  cancelling: boolean;
  activeQueryId: string | null;
  startedAt: number | null;
  elapsedMs: number;
  result: QueryResponse | null;
  error: ApiErrorInfo | null;
  limit: number;
  pendingChanges: PendingChanges;
  applying: boolean;
  mutateError: ApiErrorInfo | null;
  applyNotice: string | null;
}
