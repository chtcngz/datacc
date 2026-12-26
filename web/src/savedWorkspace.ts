import type { CopySettings } from './copyFormat';
import type { ConsoleTab } from './types';

/** What of a tab outlives a page reload: its text and place, not its results or connection. */
export interface SavedTab {
  kind: 'console' | 'table';
  title: string;
  database: string;
  sql: string;
  limit: number;
  activeSchema?: string;
  source?: { schema: string; table: string };
  whereClause?: string;
  orderByClause?: string;
  manualTx?: boolean;
  pinned?: boolean;
}

export interface SavedWorkspace {
  version: 1;
  tabs: SavedTab[];
  active: number;
  /** Read with readCopySettings. */
  copy?: unknown;
}

export function saveWorkspace(tabs: ConsoleTab[], activeTabId: string, copy?: CopySettings): SavedWorkspace {
  return {
    version: 1,
    ...(copy ? { copy } : {}),
    active: Math.max(0, tabs.findIndex((t) => t.id === activeTabId)),
    tabs: tabs.map((t) => ({
      kind: t.kind,
      title: t.title,
      database: t.database,
      sql: t.kind === 'table' ? '' : t.sql,
      limit: t.limit,
      activeSchema: t.activeSchema,
      ...(t.sourceTablePreview ? { source: t.sourceTablePreview } : {}),
      ...(t.whereClause ? { whereClause: t.whereClause } : {}),
      ...(t.orderByClause ? { orderByClause: t.orderByClause } : {}),
      ...(t.manualTx ? { manualTx: true } : {}),
      ...(t.pinned ? { pinned: true } : {}),
    })),
  };
}

const isText = (v: unknown): v is string => typeof v === 'string';

function readTab(raw: unknown): SavedTab | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const t = raw as Partial<SavedTab>;
  if (!isText(t.title) || !isText(t.sql) || !isText(t.database)) return null;
  const isTable = t.kind === 'table';
  if (isTable && !(isText(t.source?.schema) && isText(t.source?.table))) return null;
  return {
    kind: isTable ? 'table' : 'console',
    title: t.title,
    database: t.database,
    sql: t.sql,
    limit: typeof t.limit === 'number' && t.limit > 0 ? t.limit : 500,
    activeSchema: isText(t.activeSchema) ? t.activeSchema : undefined,
    source: isTable ? t.source : undefined,
    whereClause: isText(t.whereClause) ? t.whereClause : undefined,
    orderByClause: isText(t.orderByClause) ? t.orderByClause : undefined,
    manualTx: t.manualTx === true,
    pinned: t.pinned === true,
  };
}

/** Reads what the server kept; null if there is nothing usable. */
export function readWorkspace(raw: unknown): SavedWorkspace | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { version, tabs, active, copy } = raw as Partial<SavedWorkspace>;
  if (version !== 1 || !Array.isArray(tabs)) return null;
  const read = tabs.map(readTab).filter((t): t is SavedTab => t !== null);
  if (read.length === 0) return null;
  const index = typeof active === 'number' ? Math.min(Math.max(0, Math.trunc(active)), read.length - 1) : 0;
  return { version: 1, tabs: read, active: index, copy };
}

/** Names a new console: the lowest console_N no open tab has, so closed numbers are used again. */
export function nextConsoleTitle(tabs: { title: string }[]): string {
  const taken = new Set(tabs.map((t) => t.title));
  let n = 1;
  while (taken.has(`console_${n}`)) n += 1;
  return `console_${n}`;
}
