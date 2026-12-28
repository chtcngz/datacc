import { useEffect, useMemo, useRef, useState } from 'react';
import { executeQuery, generateQueryId } from '../api';
import { compareRows, dataScript, MAX_ROWS, PAGE, pageSql, planData, type DataComparison, type DataPlan, type RowDifference, type TextRow } from '../compareData';
import { compareSchemas, compareTables, lockedTables, type StructureComparison } from '../compareStructure';
import type { SchemaInfo, TableInfo } from '../types';
import { useReturnFocus } from '../useReturnFocus';
import { CloseIcon, DockSwapIcon } from './Icons';

export interface CompareSide {
  database: string;
  schema: string;
  /** '' until one is picked; both sides have none where whole schemas are compared. */
  table: string;
}

const EMPTY: CompareSide = { database: '', schema: '', table: '' };
/** Rows drawn at once; the script has all of them. */
const SHOWN = 500;

export function CompareDialog({
  start,
  databases,
  schemasOf,
  loadError,
  onNeedDatabase,
  onOpenScript,
  onClose,
}: {
  start: CompareSide;
  databases: string[];
  /** The schemas of a database, or null while they are not loaded. */
  schemasOf: (database: string) => SchemaInfo[] | null;
  loadError: (database: string) => string | null;
  onNeedDatabase: (database: string) => void;
  onOpenScript: (title: string, sql: string, database: string) => void;
  onClose: () => void;
}) {
  useReturnFocus();
  const whole = start.table === '';
  const [left, setLeft] = useState(start);
  const [right, setRight] = useState<CompareSide>(() => {
    // A table or schema of the same name elsewhere is the likely other side.
    const others = (schemasOf(start.database) ?? []).filter((s) => !s.isSystem && s.name !== start.schema);
    const twin = others.find((s) => !whole && s.tables.some((t) => t.kind === 'table' && t.name === start.table));
    if (twin) return { ...start, schema: twin.name };
    return { ...EMPTY, database: start.database, schema: whole ? '' : start.schema };
  });
  const [mode, setMode] = useState<'structure' | 'data'>('structure');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    for (const { database } of [left, right]) if (!schemasOf(database) && !loadError(database)) onNeedDatabase(database);
  }, [left, right, schemasOf, loadError, onNeedDatabase]);

  const find = (side: CompareSide) => {
    const schema = schemasOf(side.database)?.find((s) => s.name === side.schema);
    return { schema, table: schema?.tables.find((t) => t.kind === 'table' && t.name === side.table) };
  };
  const l = find(left);
  const r = find(right);
  const sameObject = left.database === right.database && left.schema === right.schema && left.table === right.table;
  const ready = !sameObject && (whole ? l.schema && r.schema : l.table && r.table);
  const label = (s: CompareSide) => [s.database, s.schema, s.table].filter(Boolean).join('.');

  const locked =
    ready && l.schema && r.schema
      ? lockedTables(
          { schema: left.schema, tables: whole ? l.schema.tables : l.table ? [l.table] : [] },
          { schema: right.schema, tables: whole ? r.schema.tables : r.table ? [r.table] : [] },
        )
      : [];
  const structure = useMemo((): StructureComparison | null => {
    if (!ready || !l.schema || !r.schema) return null;
    if (whole) return compareSchemas(l.schema, r.schema);
    return l.table && r.table
      ? compareTables({ schema: left.schema, table: l.table }, { schema: right.schema, table: r.table })
      : null;
  }, [ready, whole, l.schema, l.table, r.schema, r.table, left.schema, right.schema]);

  return (
    <div className="modal-backdrop">
      <div className="modal-card compare-modal" role="dialog" aria-modal="true" aria-label="Compare">
        <div className="modal-header">
          <span>{whole ? 'Compare Schemas' : 'Compare Tables'}</span>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
            <CloseIcon size={12} />
          </button>
        </div>
        <div className="compare-sides">
          <SidePicker name="Left" side={left} whole={whole} databases={databases} schemas={schemasOf(left.database)} error={loadError(left.database)} onChange={setLeft} />
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            title="Swap sides"
            aria-label="Swap sides"
            onClick={() => {
              setLeft(right);
              setRight(left);
            }}
          >
            <DockSwapIcon size={13} />
          </button>
          <SidePicker name="Right" side={right} whole={whole} databases={databases} schemas={schemasOf(right.database)} error={loadError(right.database)} onChange={setRight} />
        </div>
        {!whole && (
          <div className="compare-tabs" role="tablist">
            {(['structure', 'data'] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'active' : ''} onClick={() => setMode(m)}>
                {m === 'structure' ? 'Structure' : 'Data'}
              </button>
            ))}
          </div>
        )}
        {!ready ? (
          <div className="compare-empty">
            {sameObject ? 'Both sides are the same.' : `Pick a ${whole ? 'schema' : 'table'} on each side.`}
          </div>
        ) : mode === 'structure' && locked.length > 0 ? (
          <div className="compare-empty">
            {`Locked by another connection, so the structure cannot be read: ${locked.slice(0, 5).join(', ')}${locked.length > 5 ? ` and ${locked.length - 5} more` : ''}. Refresh the tree when the lock is gone.`}
          </div>
        ) : mode === 'structure' && structure ? (
          <StructurePart
            result={structure}
            whole={whole}
            onOpenScript={() => onOpenScript(`Change ${right.table || right.schema}`, structure.script, right.database)}
          />
        ) : l.table && r.table ? (
          <DataPart
            key={`${label(left)}|${label(right)}`}
            left={left}
            right={right}
            leftTable={l.table}
            rightTable={r.table}
            onOpenScript={(sql) => onOpenScript(`Sync ${right.table}`, sql, right.database)}
          />
        ) : null}
      </div>
    </div>
  );
}

function SidePicker({
  name,
  side,
  whole,
  databases,
  schemas,
  error,
  onChange,
}: {
  name: string;
  side: CompareSide;
  whole: boolean;
  databases: string[];
  schemas: SchemaInfo[] | null;
  error: string | null;
  onChange: (side: CompareSide) => void;
}) {
  const tables = schemas?.find((s) => s.name === side.schema)?.tables.filter((t) => t.kind === 'table') ?? [];
  return (
    <fieldset className="compare-side">
      <legend>{name}</legend>
      <select
        className="limit-select"
        aria-label={`${name} database`}
        value={side.database}
        onChange={(e) => onChange({ ...side, database: e.target.value })}
      >
        {databases.map((d) => (
          <option key={d}>{d}</option>
        ))}
      </select>
      {error ? (
        <span className="compare-error">{error}</span>
      ) : !schemas ? (
        <span className="spinner" />
      ) : (
        <>
          <select
            className="limit-select"
            aria-label={`${name} schema`}
            value={schemas.some((s) => s.name === side.schema) ? side.schema : ''}
            onChange={(e) => onChange({ ...side, schema: e.target.value })}
          >
            <option value="">Schema…</option>
            {schemas.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </select>
          {!whole && (
            <select
              className="limit-select"
              aria-label={`${name} table`}
              value={tables.some((t) => t.name === side.table) ? side.table : ''}
              onChange={(e) => onChange({ ...side, table: e.target.value })}
            >
              <option value="">Table…</option>
              {tables.map((t) => (
                <option key={t.name}>{t.name}</option>
              ))}
            </select>
          )}
        </>
      )}
    </fieldset>
  );
}

const MARKS = { left: ['+', 'Only on the left'], right: ['−', 'Only on the right'], changed: ['≠', 'Different'] } as const;

function StructurePart({ result, whole, onOpenScript }: { result: StructureComparison; whole: boolean; onOpenScript: () => void }) {
  return (
    <>
      <div className="compare-body">
        {result.differences.length === 0 ? (
          <div className="compare-empty">The structure is the same.</div>
        ) : (
          <table className="compare-table">
            <thead>
              <tr>
                <th aria-label="Difference" />
                {whole && <th>Table</th>}
                <th>Object</th>
                <th>Left</th>
                <th>Right</th>
              </tr>
            </thead>
            <tbody>
              {result.differences.map((d, i) => {
                const kind = d.left === null ? 'right' : d.right === null ? 'left' : 'changed';
                return (
                  <tr key={i} className={`compare-${kind}`}>
                    <td className="mark" title={MARKS[kind][1]}>
                      {MARKS[kind][0]}
                    </td>
                    {whole && <td>{d.table}</td>}
                    <td>
                      <span className="compare-kind">{d.kind}</span> {d.name}
                    </td>
                    <td className="v">{d.left}</td>
                    <td className="v">{d.right}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="modal-footer compare-footer">
        <span>Tables, columns, keys and indexes. Checks, identity columns, triggers and views are not compared.</span>
        <button
          type="button"
          className="btn btn-execute"
          disabled={!result.script}
          onClick={onOpenScript}
          title="Opens in a console and runs nothing"
        >
          Open Script: Make Right Like Left
        </button>
      </div>
    </>
  );
}

function DataPart({
  left,
  right,
  leftTable,
  rightTable,
  onOpenScript,
}: {
  left: CompareSide;
  right: CompareSide;
  leftTable: TableInfo;
  rightTable: TableInfo;
  onOpenScript: (sql: string) => void;
}) {
  const [where, setWhere] = useState('');
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [read, setRead] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ plan: DataPlan; result: DataComparison } | null>(null);
  const [show, setShow] = useState<'all' | RowDifference['kind']>('all');
  const runRef = useRef(0);
  useEffect(
    () => () => {
      runRef.current++;
    },
    [],
  );

  const plan = useMemo(() => planData(leftTable, rightTable, skipped), [leftTable, rightTable, skipped]);
  const all = useMemo(() => planData(leftTable, rightTable, new Set()), [leftTable, rightTable]);

  const compare = async () => {
    if (typeof plan === 'string') return;
    const run = ++runRef.current;
    let total = 0;
    setError(null);
    setDone(null);
    setRead(0);
    const readSide = async (side: CompareSide): Promise<TextRow[]> => {
      const rows: TextRow[] = [];
      for (;;) {
        const sql = pageSql(side.schema, side.table, plan, where, rows[rows.length - 1] ?? null);
        const page = await executeQuery(sql, generateQueryId(), PAGE, side.database);
        if (run !== runRef.current) return [];
        rows.push(...(page.rows as TextRow[]));
        total += page.rowCount;
        setRead(total);
        if (!page.truncated) return rows;
        if (rows.length >= MAX_ROWS) {
          throw new Error(`${side.table} has more than ${MAX_ROWS.toLocaleString('en-US')} rows. Compare a part of it with WHERE.`);
        }
        if (rows[rows.length - 1].slice(0, plan.key.length).includes(null)) {
          throw new Error(`The key of ${side.table} has NULLs, so its rows cannot be matched.`);
        }
      }
    };
    try {
      const [a, b] = await Promise.all([readSide(left), readSide(right)]);
      if (run === runRef.current) setDone({ plan, result: compareRows(plan, a, b) });
    } catch (err) {
      if (run !== runRef.current) return;
      // The other side stops reading.
      runRef.current++;
      setError(err instanceof Error ? err.message : 'The tables could not be read.');
      setRead(null);
      return;
    }
    if (run === runRef.current) setRead(null);
  };

  const counts = useMemo(() => {
    const n = { left: 0, right: 0, changed: 0 };
    done?.result.rows.forEach((r) => n[r.kind]++);
    return n;
  }, [done]);
  const rows = done?.result.rows.filter((r) => show === 'all' || r.kind === show) ?? [];

  if (typeof all === 'string') return <div className="compare-empty">{all}</div>;
  return (
    <>
      <form
        className="compare-options"
        onSubmit={(e) => {
          e.preventDefault();
          void compare();
        }}
      >
        <label>
          WHERE
          <input className="input" value={where} onChange={(e) => setWhere(e.target.value)} placeholder="Rows of both tables, for example created_at > '2026-01-01'" />
        </label>
        <button type="submit" className="btn btn-execute" disabled={read !== null}>
          {read === null ? 'Compare' : `Reading… ${read.toLocaleString('en-US')} rows`}
        </button>
        <div className="compare-columns">
          <span>Columns</span>
          {all.columns.map((c) => (
            <label key={c}>
              <input
                type="checkbox"
                checked={!skipped.has(c)}
                disabled={all.key.includes(c)}
                onChange={(e) => {
                  const next = new Set(skipped);
                  if (e.target.checked) next.delete(c);
                  else next.add(c);
                  setSkipped(next);
                }}
              />
              {c}
            </label>
          ))}
        </div>
      </form>
      <div className="compare-body">
        {error && <div className="inline-banner error import-error">{error}</div>}
        {done && (
          <>
            <div className="compare-counts" role="status">
              {(['all', 'changed', 'left', 'right'] as const).map((k) => (
                <button key={k} type="button" className={`btn btn-ghost${show === k ? ' active-tb' : ''}`} onClick={() => setShow(k)}>
                  {k === 'all' ? 'All differences' : MARKS[k][1]}{' '}
                  {(k === 'all' ? done.result.rows.length : counts[k]).toLocaleString('en-US')}
                </button>
              ))}
              <span>{done.result.same.toLocaleString('en-US')} rows are the same</span>
            </div>
            {rows.length > 0 && (
              <table className="compare-table data">
                <thead>
                  <tr>
                    <th aria-label="Difference" />
                    {done.plan.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, SHOWN).map((r) => (
                    <tr key={JSON.stringify((r.left ?? r.right)!.slice(0, done.plan.key.length))} className={`compare-${r.kind}`}>
                      <td className="mark" title={MARKS[r.kind][1]}>
                        {MARKS[r.kind][0]}
                      </td>
                      {done.plan.columns.map((c, i) => {
                        const differs = r.left && r.right && r.left[i] !== r.right[i];
                        return (
                          <td key={c} className={differs ? 'v differs' : 'v'}>
                            {differs ? (
                              <>
                                <ValueText value={r.left![i]} />
                                <span className="arrow"> | </span>
                                <ValueText value={r.right![i]} />
                              </>
                            ) : (
                              <ValueText value={(r.left ?? r.right)![i]} />
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {rows.length > SHOWN && (
              <div className="compare-more">The first {SHOWN} are shown. The script has all of them.</div>
            )}
          </>
        )}
      </div>
      <div className="modal-footer compare-footer">
        <span>Different cells show left | right. Columns that only one table has are left out.</span>
        <button
          type="button"
          className="btn btn-execute"
          disabled={!done || done.result.rows.length === 0}
          title="Opens in a console and runs nothing"
          onClick={() => done && onOpenScript(dataScript(right.schema, right.table, done.plan, done.result.rows))}
        >
          Open Script: Make Right Like Left
        </button>
      </div>
    </>
  );
}

function ValueText({ value }: { value: string | null }) {
  if (value === null) return <span className="cell-null">NULL</span>;
  return <span title={value}>{value.length > 80 ? `${value.slice(0, 80)}…` : value}</span>;
}
