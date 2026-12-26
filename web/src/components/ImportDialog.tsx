import { useEffect, useMemo, useState } from 'react';
import { ApiError } from '../api';
import {
  copyCsv,
  DELIMITERS,
  decodeText,
  guessDelimiter,
  guessType,
  matchColumns,
  parseCsv,
  parseJsonRows,
  valueFor,
  withHeader,
  type ImportData,
} from '../importFile';
import { createTableSql } from '../tableSql';
import type { TableInfo } from '../types';
import { useReturnFocus } from '../useReturnFocus';
import { readXlsx, type XlsxSheet } from '../xlsxFile';
import { CloseIcon } from './Icons';

export interface ImportTarget {
  file: File;
  schema: string;
  /** null imports into a new table. */
  table: TableInfo | null;
}

interface Pick {
  /** The table's column, or the name of the new one; '' leaves the file's column out. */
  column: string;
  type: string;
}

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const PREVIEW_ROWS = 5;
const DELIMITER_NAMES: Record<string, string> = { ',': 'Comma', ';': 'Semicolon', '\t': 'Tab', '|': 'Pipe' };

export function ImportDialog({
  target,
  onImport,
  onDone,
  onClose,
}: {
  target: ImportTarget;
  /** Sends the rows; rejects with the server's error. Resolves to how many went in. */
  onImport: (table: string, columns: string[], csv: string[], createSql?: string) => Promise<number>;
  onDone: (table: string) => void;
  onClose: () => void;
}) {
  useReturnFocus();
  const { file, schema, table } = target;
  const isJson = /\.(json|jsonl|ndjson)$/i.test(file.name);
  const isExcel = /\.xlsx?$/i.test(file.name);
  const [source, setSource] = useState<{ text: string; encoding: string } | { sheets: XlsxSheet[] } | null>(null);
  const [sheet, setSheet] = useState(0);
  const [delimiter, setDelimiter] = useState(',');
  const [hasHeader, setHasHeader] = useState(true);
  const [name, setName] = useState(() => table?.name ?? file.name.replace(/\.[^.]*$/, ''));
  const [picks, setPicks] = useState<Pick[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imported, setImported] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    if (file.size > MAX_FILE_BYTES) {
      setError('The file is larger than 200 MB.');
      return;
    }
    file.arrayBuffer().then(
      async (buffer) => {
        const bytes = new Uint8Array(buffer);
        if (isExcel) {
          try {
            const sheets = await readXlsx(bytes);
            if (!live) return;
            // The first sheet with rows is most likely the wanted one.
            setSheet(Math.max(0, sheets.findIndex((s) => s.rows.length > 0)));
            setSource({ sheets });
          } catch (err) {
            if (live) setError(err instanceof Error ? err.message : 'The file could not be read.');
          }
          return;
        }
        if (!live) return;
        const decoded = decodeText(bytes);
        setDelimiter(guessDelimiter(decoded.text));
        setSource(decoded);
      },
      () => live && setError('The file could not be read.'),
    );
    return () => {
      live = false;
    };
  }, [file, isExcel]);

  const parsed = useMemo((): { data: ImportData | null; problem: string | null } => {
    if (!source) return { data: null, problem: null };
    try {
      const data = 'sheets' in source
        ? withHeader(source.sheets[sheet]?.rows ?? [], hasHeader)
        : isJson ? parseJsonRows(source.text) : withHeader(parseCsv(source.text, delimiter), hasHeader);
      return data.rows.length > 0 ? { data, problem: null } : { data: null, problem: 'The file has no rows.' };
    } catch (err) {
      return { data: null, problem: err instanceof Error ? err.message : 'The file could not be read.' };
    }
  }, [source, sheet, isJson, delimiter, hasHeader]);
  const { data } = parsed;

  useEffect(() => {
    if (!data) return;
    if (table) {
      const matched = matchColumns(data.header, table.columns.map((c) => c.name));
      // Columns without names go in order.
      const byOrder = matched.every((c) => c === null);
      setPicks(
        matched.map((c, i) => {
          const column = table.columns.find((x) => x.name === c) ?? (byOrder ? table.columns[i] : undefined);
          return { column: column?.name ?? '', type: column?.type ?? '' };
        }),
      );
    } else {
      setPicks(data.header.map((h, i) => ({ column: h, type: guessType(data.rows, i) })));
    }
  }, [data, table]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const chosen = picks.map((p, index) => ({ ...p, column: p.column.trim(), index })).filter((p) => p.column);
  const twice = chosen.find((p, i) => chosen.findIndex((q) => q.column === p.column) !== i);
  const problem =
    parsed.problem ??
    (!data
      ? null
      : !name.trim()
        ? 'The table needs a name.'
        : chosen.length === 0
          ? 'Choose at least one column.'
          : twice
            ? `Column ${twice.column} is chosen twice.`
            : null);

  const run = async () => {
    if (!data || problem || busy) return;
    setBusy(true);
    setError(null);
    // Lets the button change before a large file is written out.
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    try {
      const createSql = table
        ? undefined
        : createTableSql({
            schema,
            name,
            columns: chosen.map((p) => ({ name: p.column, type: p.type, notNull: false, default: '', primaryKey: false })),
          });
      const csv = copyCsv(data.rows, chosen);
      setImported(await onImport(name.trim(), chosen.map((p) => p.column), csv, createSql));
    } catch (err) {
      const detail = err instanceof ApiError && err.info.detail ? `\n${err.info.detail}` : '';
      setError(`${err instanceof Error ? err.message : 'The import failed.'}${detail}`);
    }
    setBusy(false);
  };

  const setPick = (index: number, patch: Partial<Pick>) =>
    setPicks((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  const preview = data?.rows.slice(0, PREVIEW_ROWS) ?? [];
  const title = table ? `Import into ${schema}.${table.name}` : `Import into a new table in ${schema}`;

  return (
    <div className="modal-backdrop">
      <form
        className="modal-card import-dialog"
        style={{ maxWidth: 820 }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (imported !== null) onDone(name.trim());
          else void run();
        }}
      >
        <div className="modal-header">
          <span>{title}</span>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close" disabled={busy}>
            <CloseIcon size={12} />
          </button>
        </div>
        {imported !== null ? (
          <div className="structure-body" role="status">
            {imported.toLocaleString('en-US')} {imported === 1 ? 'row' : 'rows'} imported into {schema}.{name.trim()}.
          </div>
        ) : (
          <div className="structure-body">
            <div className="import-options">
              <span>
                {file.name}
                {data && ` · ${data.rows.length.toLocaleString('en-US')} rows`}
                {source && 'encoding' in source && ` · ${source.encoding}`}
              </span>
              {!isJson && (
                <>
                  {source && 'sheets' in source && source.sheets.length > 1 && (
                    <label className="structure-check">
                      <span>Sheet</span>
                      <select className="limit-select" value={sheet} onChange={(e) => setSheet(Number(e.target.value))}>
                        {source.sheets.map((s, i) => (
                          <option key={i} value={i}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {!isExcel && (
                  <label className="structure-check">
                    <span>Delimiter</span>
                    <select className="limit-select" value={delimiter} onChange={(e) => setDelimiter(e.target.value)}>
                      {DELIMITERS.map((d) => (
                        <option key={d} value={d}>
                          {DELIMITER_NAMES[d]}
                        </option>
                      ))}
                    </select>
                  </label>
                  )}
                  <label className="structure-check">
                    <input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} />
                    <span>First row has the names</span>
                  </label>
                </>
              )}
            </div>
            {!table && (
              <label className="structure-name">
                <span>Name</span>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            {!source && !error && <div>Reading…</div>}
            {data && picks.length === data.header.length && (
              <div className="structure-columns">
                <table>
                  <thead>
                    <tr>
                      <th>In the file</th>
                      <th>{table ? 'Column' : 'New column'}</th>
                      <th>Type</th>
                      <th>First values</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.header.map((h, i) => (
                      <tr key={h} className={picks[i].column.trim() ? '' : 'skipped'}>
                        <td>{h}</td>
                        <td>
                          {table ? (
                            <select
                              className="limit-select"
                              aria-label={`Column for ${h}`}
                              value={picks[i].column}
                              onChange={(e) =>
                                setPick(i, {
                                  column: e.target.value,
                                  type: table.columns.find((c) => c.name === e.target.value)?.type ?? '',
                                })
                              }
                            >
                              <option value="">(skip)</option>
                              {table.columns.map((c) => (
                                <option key={c.name} value={c.name}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              className="input"
                              aria-label={`Name for ${h}`}
                              placeholder="(skip)"
                              value={picks[i].column}
                              onChange={(e) => setPick(i, { column: e.target.value })}
                            />
                          )}
                        </td>
                        <td>
                          {table ? (
                            <code>{picks[i].type}</code>
                          ) : (
                            <input
                              className="input"
                              aria-label={`Type for ${h}`}
                              value={picks[i].type}
                              onChange={(e) => setPick(i, { type: e.target.value })}
                            />
                          )}
                        </td>
                        <td className="import-values">
                          {preview.map((row) => valueFor(row[i] ?? null, picks[i].type)?.slice(0, 40) ?? 'NULL').join(' · ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {(error ?? problem) && <div className="inline-banner error import-error">{error ?? problem}</div>}
          </div>
        )}
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {imported !== null ? 'Close' : 'Cancel'}
          </button>
          {imported !== null ? (
            <button type="submit" className="btn btn-execute" autoFocus>
              Open Data
            </button>
          ) : (
            <button type="submit" className="btn btn-execute" disabled={!data || Boolean(problem) || busy}>
              {busy ? 'Importing…' : 'Import'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
