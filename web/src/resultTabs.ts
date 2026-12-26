import { withUniqueNames } from './resultSource.ts';
import { isReadOnlySql, maskSql, splitStatements } from './sqlStatement.ts';
import type { PendingChanges, QueryResponse, ResultSet } from './types';

/** One result of a run, with the statement that gave it. */
export interface ResultTab {
  title: string;
  /** The whole run if its results cannot be told apart by statement. */
  sql: string;
  result: QueryResponse;
  /** Stays when the console runs something else. */
  pinned?: boolean;
  /** The page of rows in view, from 0. */
  page?: number;
  /** All rows of the query, once counted. */
  total?: number | null;
  counting?: boolean;
}

/** Whether another page can be read: that runs the statement again, so it must be one that only reads. */
export function isPageable(tab: ResultTab | undefined): tab is ResultTab {
  return (
    tab !== undefined &&
    tab.result.columns.length > 0 &&
    isReadOnlySql(tab.sql) &&
    splitStatements(tab.sql).length === 1 &&
    !/^\s*show\b/i.test(maskSql(tab.sql))
  );
}

/** Counts the rows of a query. The line break ends a comment that the query may end with. */
export function countSql(sql: string): string {
  return `SELECT count(*) FROM (${splitStatements(sql)[0].sql}\n) AS counted;`;
}

const MAX_TITLE = 32;

/** As in DataGrip, a comment before the query names its result. */
function commentTitle(sql: string): string | null {
  const m = /^\s*(?:--([^\n]*)|\/\*([\s\S]*?)\*\/)/.exec(sql);
  const text = (m?.[1] ?? m?.[2] ?? '').replace(/\s+/g, ' ').trim();
  return text ? (text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text) : null;
}

function titleOf(set: ResultSet, sql: string | undefined, index: number): string {
  const fromComment = sql ? commentTitle(sql) : null;
  if (fromComment) return fromComment;
  if (set.columns.length === 0) return set.commandTag || `Statement ${index + 1}`;
  return set.table?.name ?? `Result ${index + 1}`;
}

export function resultTabsOf(sql: string, response: QueryResponse): ResultTab[] {
  const { moreResults = [], ...first } = response;
  const sets: ResultSet[] = [first, ...moreResults].map(withUniqueNames);
  const statements = splitStatements(sql);
  const matched = statements.length === sets.length;
  return sets.map((set, i) => ({
    title: titleOf(set, matched ? statements[i].sql : undefined, i),
    sql: matched ? statements[i].sql : sql,
    result: { ...first, ...set },
  }));
}

/** The result to show first: the first with rows, else the last statement's. */
export function firstShown(tabs: ResultTab[]): number {
  const withRows = tabs.findIndex((t) => t.result.columns.length > 0);
  return withRows === -1 ? tabs.length - 1 : withRows;
}

/** The results after a run: the pinned ones stay before the new ones. */
export function afterRun(before: ResultTab[], fresh: ResultTab[]): { results: ResultTab[]; activeResult: number } {
  const kept = before.filter((r) => r.pinned);
  return { results: [...kept, ...fresh], activeResult: kept.length + firstShown(fresh) };
}

/**
 * The result as it stands after its staged edits are written, for SQL that must not run again just
 * to show them. Inserted rows are left out: their defaults are not known.
 */
export function withAppliedChanges(result: QueryResponse, pending: PendingChanges): QueryResponse {
  const rows = result.rows
    .map((row, i) => {
      const patch = pending.updates[i];
      return patch ? row.map((v, c) => (result.columns[c].name in patch ? patch[result.columns[c].name] : v)) : row;
    })
    .filter((_, i) => !pending.deletes[i]);
  return { ...result, rows, rowCount: rows.length };
}
