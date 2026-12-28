import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchPgSizes } from '../api';
import type { PgSizes } from '../types';
import { useReturnFocus } from '../useReturnFocus';
import { CloseIcon } from './Icons';
import { PgActivityView } from './PgActivityView';
import { PgSizesView } from './PgSizesView';

const VIEWS = [
  { id: 'activity', label: 'Activity' },
  { id: 'tables', label: 'Table sizes' },
  { id: 'indexes', label: 'Indexes' },
] as const;
export type PgServerView = (typeof VIEWS)[number]['id'];

interface PgServerDialogProps {
  view: PgServerView;
  /** The database whose sizes are shown first. */
  database: string;
  databases: string[];
  onOpenSql: (title: string, sql: string, database: string) => void;
  onOpenTable: (schema: string, table: string, database: string) => void;
  onAuthError: () => void;
  onClose: () => void;
}

/** What the PostgreSQL server does, and what its tables and indexes take. */
export function PgServerDialog({ view: first, database: startDatabase, databases, onOpenSql, onOpenTable, onAuthError, onClose }: PgServerDialogProps) {
  const [view, setView] = useState<PgServerView>(first);
  const [database, setDatabase] = useState(startDatabase);
  const [sizes, setSizes] = useState<PgSizes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const [loading, setLoading] = useState(false);
  useReturnFocus();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The two lists of sizes are one answer of the server. It is asked for when one is first looked at.
  const wanted = view !== 'activity';
  useEffect(() => {
    if (!wanted) return;
    let over = false;
    setLoading(true);
    setError(null);
    fetchPgSizes(database)
      .then((s) => !over && setSizes(s))
      .catch((err) => {
        if (over) return;
        if (err instanceof ApiError && err.status === 401) onAuthError();
        else setError(err instanceof Error ? err.message : 'The sizes could not be read.');
      })
      .finally(() => !over && setLoading(false));
    return () => {
      over = true;
    };
    // onAuthError is a new function each time the app is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, database, loads]);

  const refresh = useCallback(() => setLoads((n) => n + 1), []);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card redis-server-modal pg-server-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="PostgreSQL server">
        <div className="modal-header">
          <div className="pg-server-title">
            <span>PostgreSQL Server</span>
            <div role="tablist">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="tab"
                  aria-selected={view === v.id}
                  className={`redis-info-tab${view === v.id ? ' active' : ''}`}
                  onClick={() => setView(v.id)}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
            <CloseIcon size={12} />
          </button>
        </div>
        {view === 'activity' ? (
          <PgActivityView onOpenSql={onOpenSql} onAuthError={onAuthError} />
        ) : (
          <PgSizesView
            key={view}
            view={view}
            sizes={sizes?.database === database ? sizes : null}
            error={error}
            loading={loading}
            database={database}
            databases={databases}
            onDatabase={setDatabase}
            onRefresh={refresh}
            onOpenSql={onOpenSql}
            onOpenTable={onOpenTable}
          />
        )}
      </div>
    </div>
  );
}
