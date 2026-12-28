import { useEffect, useMemo, useState } from 'react';
import {
  alterTableSql,
  createTableSql,
  draftOf,
  draftProblem,
  dropSql,
  emptyColumn,
  renameSql,
  type ColumnDraft,
  type ObjectRef,
  type TableDraft,
} from '../tableSql';
import type { TableInfo } from '../types';
import { useReturnFocus } from '../useReturnFocus';
import { CloseIcon, PlusIcon, TrashIcon } from './Icons';

/** A change of the structure. It ends as SQL, which is shown before it runs. */
export type StructureChange =
  | { kind: 'table'; schema: string; /** null makes a new one. */ table: TableInfo | null }
  | { kind: 'rename' | 'drop'; ref: ObjectRef };

const TYPES = [
  'bigint', 'bigserial', 'boolean', 'bytea', 'date', 'double precision', 'integer', 'interval', 'jsonb', 'numeric',
  'numeric(10,2)', 'serial', 'smallint', 'text', 'text[]', 'time', 'timestamp', 'timestamp with time zone', 'uuid',
  'varchar(255)',
];

export function StructureDialog({
  change,
  typeNames,
  live,
  onRun,
  onClose,
}: {
  change: StructureChange;
  /** The database's own types, offered beside the built-in ones. */
  typeNames: string[];
  live: boolean;
  /** Runs the SQL; rejects with the server's error. */
  onRun: (sql: string, newName?: string) => Promise<void>;
  onClose: () => void;
}) {
  useReturnFocus();
  const [draft, setDraft] = useState<TableDraft>(() => {
    if (change.kind !== 'table') return { schema: '', name: change.ref.name, columns: [] };
    if (change.table) return draftOf(change.schema, change.table);
    return {
      schema: change.schema,
      name: '',
      columns: [{ name: 'id', type: 'bigserial', notNull: true, default: '', primaryKey: true }],
    };
  });
  const [cascade, setCascade] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const problem = change.kind === 'table' ? draftProblem(draft) : draft.name.trim() ? null : 'A name is needed.';
  const sql = useMemo(() => {
    if (problem) return '';
    if (change.kind === 'table') return change.table ? alterTableSql(change.table, draft) : createTableSql(draft);
    if (change.kind === 'drop') return dropSql(change.ref, cascade);
    return draft.name.trim() === change.ref.name ? '' : renameSql(change.ref, draft.name);
  }, [change, draft, cascade, problem]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const run = async () => {
    if (!sql || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRun(sql, change.kind === 'drop' ? undefined : draft.name.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The change failed.');
      setBusy(false);
    }
  };

  const setColumn = (index: number, patch: Partial<ColumnDraft>) =>
    setDraft((d) => ({ ...d, columns: d.columns.map((c, i) => (i === index ? { ...c, ...patch } : c)) }));

  const title =
    change.kind === 'table'
      ? change.table
        ? `Modify ${change.schema}.${change.table.name}`
        : `Create table in ${change.schema}`
      : `${change.kind === 'drop' ? 'Drop' : 'Rename'} ${change.ref.kind} ${change.ref.name}`;

  return (
    <div className="modal-backdrop">
      <form
        className="modal-card structure-dialog"
        style={{ maxWidth: change.kind === 'table' ? 820 : 480 }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="modal-header">
          <span>{title}</span>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close" disabled={busy}>
            <CloseIcon size={12} />
          </button>
        </div>
        <div className="structure-body">
          {change.kind === 'table' && change.table?.locked && (
            <div className="structure-note">
              Another connection has locked this table, so its column defaults are not shown. Refresh the tree when the lock is gone.
            </div>
          )}
          {change.kind !== 'drop' && (
            <label className="structure-name">
              <span>Name</span>
              <input
                className="input"
                autoFocus
                value={draft.name}
                onFocus={(e) => change.kind === 'rename' && e.target.select()}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              />
            </label>
          )}
          {change.kind === 'drop' && (
            <label className="structure-check">
              <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} />
              <span>Also drop what depends on it (cascade)</span>
            </label>
          )}
          {change.kind === 'table' && (
            <>
              <div className="structure-columns">
                <table>
                  <thead>
                    <tr>
                      <th>Column</th>
                      <th>Type</th>
                      <th>Default</th>
                      <th>Not null</th>
                      <th>Key</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {draft.columns.map((c, i) => (
                      <tr key={i}>
                        <td>
                          <input
                            className="input"
                            aria-label={`Name of column ${i + 1}`}
                            value={c.name}
                            onChange={(e) => setColumn(i, { name: e.target.value })}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            aria-label={`Type of column ${i + 1}`}
                            list="structure-types"
                            value={c.type}
                            onChange={(e) => setColumn(i, { type: e.target.value })}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            aria-label={`Default of column ${i + 1}`}
                            placeholder="SQL expression"
                            value={c.default}
                            onChange={(e) => setColumn(i, { default: e.target.value })}
                          />
                        </td>
                        <td className="c">
                          <input
                            type="checkbox"
                            aria-label={`Column ${i + 1} is not null`}
                            checked={c.notNull || c.primaryKey}
                            disabled={c.primaryKey}
                            onChange={(e) => setColumn(i, { notNull: e.target.checked })}
                          />
                        </td>
                        <td className="c">
                          <input
                            type="checkbox"
                            aria-label={`Column ${i + 1} is in the primary key`}
                            checked={c.primaryKey}
                            onChange={(e) => setColumn(i, { primaryKey: e.target.checked })}
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-icon btn-ghost btn-remove"
                            title={`Remove ${c.name || 'column'}`}
                            aria-label={`Remove column ${i + 1}`}
                            onClick={() => setDraft((d) => ({ ...d, columns: d.columns.filter((_, j) => j !== i) }))}
                          >
                            <TrashIcon size={12} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <datalist id="structure-types">
                  {[...TYPES, ...typeNames].map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setDraft((d) => ({ ...d, columns: [...d.columns, emptyColumn()] }))}
              >
                <PlusIcon size={12} />
                <span>Add Column</span>
              </button>
            </>
          )}
          <pre className="structure-sql">{problem ?? (sql || 'No changes.')}</pre>
          {live && sql && (
            <div className="inline-banner error">
              This is a live database. The change locks the table: everyone who uses it waits until it is done.
            </div>
          )}
          {error && <div className="inline-banner error">{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            className={`btn ${change.kind === 'drop' ? 'btn-danger' : 'btn-execute'}`}
            autoFocus={change.kind === 'drop'}
            disabled={!sql || busy}
          >
            {busy ? 'Running…' : change.kind === 'drop' ? 'Drop' : 'Execute'}
          </button>
        </div>
      </form>
    </div>
  );
}
