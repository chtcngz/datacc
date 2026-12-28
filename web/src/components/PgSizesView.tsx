import { useState } from 'react';
import { formatBytes } from '../memoryTally';
import { countedText, indexColumns, indexRows, isUnused, tableRows, type IndexSort, type TableSort } from '../serverActivity';
import { dropIndexSql } from '../tableSql';
import type { PgIndexSize, PgSizes } from '../types';

/** More rows than this are not drawn; the filter finds the rest. */
const ROWS = 500;

const NEEDED: Record<NonNullable<PgIndexSize['needed']>, [string, string]> = {
  primary: ['Primary key', 'It keeps the primary key'],
  unique: ['Unique', 'It keeps values from being there twice'],
  constraint: ['Constraint', 'An EXCLUDE constraint needs it'],
  replica: ['Replica identity', 'Replication finds rows with it'],
  partition: ['Of partitions', 'It belongs to the index of the partitioned table, and is dropped with that'],
};

interface PgSizesViewProps {
  view: 'tables' | 'indexes';
  sizes: PgSizes | null;
  error: string | null;
  loading: boolean;
  database: string;
  databases: string[];
  onDatabase: (name: string) => void;
  onRefresh: () => void;
  onOpenSql: (title: string, sql: string, database: string) => void;
  onOpenTable: (schema: string, table: string, database: string) => void;
}

/** What the tables or the indexes of a database take, and whether queries use them. */
export function PgSizesView({ view, sizes, error, loading, database, databases, onDatabase, onRefresh, onOpenSql, onOpenTable }: PgSizesViewProps) {
  const [filter, setFilter] = useState('');
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [sort, setSort] = useState<string>(view === 'tables' ? 'totalBytes' : 'bytes');
  const [up, setUp] = useState(false);

  const tables = sizes && view === 'tables' ? tableRows(sizes, filter, sort as TableSort, up) : [];
  const indexes = sizes && view === 'indexes' ? indexRows(sizes, filter, unusedOnly, sort as IndexSort, up) : [];
  const unused = sizes?.indexes.filter(isUnused) ?? [];
  const found = view === 'tables' ? tables.length : indexes.length;
  const largest = Math.max(1, ...(view === 'tables' ? (sizes?.tables ?? []).map((t) => t.totalBytes) : (sizes?.indexes ?? []).map((i) => i.bytes)));
  const counted = sizes && countedText(sizes, Date.now());

  const header = (key: string, label: string, width: number | undefined, numeric = true, title?: string) => (
    <th style={{ width }} className={numeric ? 'num' : ''} title={title} aria-sort={sort === key ? (up ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className="redis-sort-btn"
        onClick={() => {
          setUp(sort === key ? !up : !numeric);
          setSort(key);
        }}
      >
        {label}
        {sort === key ? (up ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );
  const size = (bytes: number, estimated?: boolean) => (
    <td className="status-mono num" title={estimated ? 'Locked now, so this is the size when the server cleaned it last' : undefined}>
      <span className="pg-size">
        <span className="pg-bar" aria-hidden="true">
          <span style={{ width: `${(100 * bytes) / largest}%` }} />
        </span>
        <span className="pg-size-number">{estimated && '≈ '}{formatBytes(bytes)}</span>
      </span>
    </td>
  );
  const name = (schema: string, text: string) => (
    <>
      {schema !== 'public' && <span className="pg-dim">{schema}.</span>}
      {text}
    </>
  );

  return (
    <>
      <div className="redis-server-tools">
        <select className="limit-select" aria-label="Database" value={database} disabled={loading} onChange={(e) => onDatabase(e.target.value)}>
          {[...new Set([database, ...databases])].map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <input
          type="text"
          className="input"
          style={{ flex: 1, minWidth: 80 }}
          placeholder={view === 'tables' ? 'Filter by table or schema' : 'Filter by index, table or column'}
          aria-label={view === 'tables' ? 'Filter the tables' : 'Filter the indexes'}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {view === 'indexes' && (
          <label className="pg-check" title="No query read them since the counting began, and no key or constraint needs them">
            <input type="checkbox" checked={unusedOnly} onChange={(e) => setUnusedOnly(e.target.checked)} />
            Only unused{sizes ? ` (${unused.length}, ${formatBytes(unused.reduce((sum, i) => sum + i.bytes, 0))})` : ''}
          </label>
        )}
        <button type="button" className="btn redis-server-btn" disabled={loading} onClick={onRefresh}>
          {loading ? 'Reading…' : 'Refresh'}
        </button>
      </div>
      {error && <div className="inline-banner error">{error}</div>}
      {view === 'indexes' && sizes && unused.length > 0 && (counted?.short || sizes.replica) && (
        <div className="inline-banner warning">
          {sizes.replica
            ? 'This server is a replica and counts only its own queries. Look at the main server too before you drop an index.'
            : `${counted?.text}. That is a short time: an index that a monthly report needs looks unused too.`}
        </div>
      )}
      <div className="redis-info-body">
        {view === 'tables' ? (
          <table className="redis-kv-table dg-redis-table pg-table">
            <thead>
              <tr>
                {header('name', 'Table', undefined, false)}
                {header('totalBytes', 'Total', 170)}
                {header('tableBytes', 'Rows take', 92)}
                {header('toastBytes', 'Long values', 98, true, 'Values too long for a row, which the server stores apart (TOAST)')}
                {header('indexBytes', 'Indexes', 88)}
                {header('rows', 'Rows', 96, true, 'The estimate of the server')}
                {header('deadRows', 'Dead rows', 90, true, 'Old versions of changed and deleted rows, until the server cleans the table')}
                {header('seqScans', 'Full reads', 88, true, 'How often a query read the whole table')}
                {header('indexScans', 'By index', 88, true, 'How often a query went through an index')}
              </tr>
            </thead>
            <tbody>
              {tables.slice(0, ROWS).map((t) => (
                <tr key={`${t.schema}.${t.name}`}>
                  <td className="pg-cut">
                    <button type="button" className="redis-key-link" title={`Open ${t.schema}.${t.name}`} onClick={() => onOpenTable(t.schema, t.name, database)}>
                      {name(t.schema, t.name)}
                    </button>
                    {(t.partitionOf || t.kind === 'matview') && <span className="pg-dim"> {t.partitionOf ? `partition of ${t.partitionOf}` : 'materialized view'}</span>}
                  </td>
                  {size(t.totalBytes, t.estimated)}
                  <td className="status-mono num">{formatBytes(t.tableBytes)}</td>
                  <td className="status-mono num">{formatBytes(t.toastBytes)}</td>
                  <td className="status-mono num">{formatBytes(t.indexBytes)}</td>
                  <td className="status-mono num">{t.rows < 0 ? '?' : t.rows.toLocaleString()}</td>
                  <td className="status-mono num" title={t.vacuumed ? `Cleaned last: ${new Date(t.vacuumed).toLocaleString()}` : 'Not cleaned since the counting began'}>
                    {t.deadRows.toLocaleString()}
                  </td>
                  <td className="status-mono num">{t.seqScans.toLocaleString()}</td>
                  <td className="status-mono num">{t.indexScans.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="redis-kv-table dg-redis-table pg-table">
            <thead>
              <tr>
                {header('name', 'Index', undefined, false)}
                {header('table', 'Table', 170, false)}
                <th>Columns</th>
                {header('bytes', 'Size', 170)}
                {header('scans', 'Used', 90, true, 'How often a query read it')}
                <th style={{ width: 116 }}>Kind</th>
                <th style={{ width: 70 }} aria-label="Drop" />
              </tr>
            </thead>
            <tbody>
              {indexes.slice(0, ROWS).map((i) => (
                <tr key={`${i.schema}.${i.name}`}>
                  <td className="pg-cut status-mono" title={i.definition || i.name}>{name(i.schema, i.name)}</td>
                  <td className="pg-cut">
                    <button type="button" className="redis-key-link" title={`Open ${i.schema}.${i.table}`} onClick={() => onOpenTable(i.schema, i.table, database)}>
                      {i.table}
                    </button>
                  </td>
                  <td className="pg-cut status-mono" title={i.definition}>{i.definition ? indexColumns(i.definition) : <span className="pg-dim">table is locked</span>}</td>
                  {size(i.bytes, i.estimated)}
                  <td className="status-mono num">{i.scans.toLocaleString()}</td>
                  <td>
                    {i.invalid ? (
                      <span className="pg-tag bad" title="It was not finished (CREATE INDEX CONCURRENTLY failed): it costs time on every write and helps no query. Drop it and make it again.">
                        Not valid
                      </span>
                    ) : i.needed ? (
                      <span className="pg-dim" title={NEEDED[i.needed][1]}>{NEEDED[i.needed][0]}</span>
                    ) : (
                      isUnused(i) && <span className="pg-tag warn">Unused</span>
                    )}
                  </td>
                  <td className="pg-action">
                    {(isUnused(i) || (i.invalid && i.needed !== 'primary' && i.needed !== 'constraint')) && (
                      <button
                        type="button"
                        className="btn redis-server-btn"
                        title="Opens the DROP INDEX in a console. Nothing is dropped until you run it."
                        onClick={() => onOpenSql(`Drop ${i.name}`, dropIndexSql(i), database)}
                      >
                        Drop…
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {sizes && found === 0 && (
          <div className="lf-empty">
            {filter.trim() ? 'Nothing matches.' : view === 'tables' ? 'No tables.' : unusedOnly ? 'Every index is used or needed.' : 'No indexes.'}
          </div>
        )}
        {!sizes && loading && <div className="results-empty">Reading…</div>}
      </div>
      <div className="redis-server-foot">
        {sizes &&
          [
            `${database}: ${formatBytes(sizes.bytes)}`,
            `${found.toLocaleString()} ${view === 'tables' ? (found === 1 ? 'table' : 'tables') : found === 1 ? 'index' : 'indexes'}`,
            found > ROWS && `the first ${ROWS} are shown`,
            counted?.text,
          ]
            .filter(Boolean)
            .join(' · ')}
      </div>
    </>
  );
}
