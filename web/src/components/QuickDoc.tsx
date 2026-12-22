import { useEffect } from 'react';
import type { SqlObject } from '../sqlObjects';
import { useReturnFocus } from '../useReturnFocus';
import { CloseIcon } from './Icons';

const KINDS = { table: 'Table', view: 'View', matview: 'Materialized view', foreign_table: 'Foreign table' };

/** What datacc knows about a table and its columns, without opening it (Ctrl+Q). */
export function QuickDoc({
  object: { schemaName, table, column },
  onOpenData,
  onViewDDL,
  onClose,
}: {
  object: SqlObject;
  onOpenData: () => void;
  onViewDDL: () => void;
  onClose: () => void;
}) {
  useReturnFocus();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && !((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'q')) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const keys = (table.keys ?? []).filter((k) => !column || k.columns.includes(column));
  const indexes = table.indexes.filter((i) => !column || i.columns.includes(column));

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card quick-doc"
        role="dialog"
        aria-modal="true"
        aria-label="Quick Documentation"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>
            {schemaName}.{table.name}
            {column ? `.${column}` : ''}
          </span>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
            <CloseIcon size={12} />
          </button>
        </div>
        <div className="quick-doc-body">
          <div className="quick-doc-meta">
            {KINDS[table.kind]}
            {table.estimatedRows !== null && table.estimatedRows >= 0
              ? ` · about ${table.estimatedRows.toLocaleString('en-US')} rows`
              : ''}
          </div>
          <table>
            <tbody>
              {table.columns
                .filter((c) => !column || c.name === column)
                .map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td className="t">{c.type}</td>
                    <td>
                      {[c.isPrimaryKey && 'primary key', !c.nullable && 'not null', c.default && `default ${c.default}`]
                        .filter(Boolean)
                        .join(', ')}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          {[...keys, ...indexes].length > 0 && (
            <ul>
              {keys.map((k) => (
                <li key={`k${k.name}`}>
                  {k.name} <code>{k.definition}</code>
                </li>
              ))}
              {indexes.map((i) => (
                <li key={`i${i.name}`}>
                  <code>{i.definition}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onViewDDL}>
            DDL
          </button>
          <button type="button" className="btn btn-execute" autoFocus onClick={onOpenData}>
            Open Data
          </button>
        </div>
      </div>
    </div>
  );
}
