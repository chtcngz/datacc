import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchRedisInfo } from '../api';
import type { RedisInfoResponse } from '../types';
import { useReturnFocus } from '../useReturnFocus';
import { CloseIcon } from './Icons';
import { RedisMemory } from './RedisMemory';
import { RedisSlowLog } from './RedisSlowLog';

interface RedisServerDialogProps {
  db: number;
  onOpenKey: (key: string) => void;
  onAuthError: () => void;
  onClose: () => void;
}

const VIEWS = [
  { id: 'info', label: 'Info' },
  { id: 'slowlog', label: 'Slow log' },
  { id: 'memory', label: 'Memory' },
] as const;

export function RedisServerDialog({ db, onOpenKey, onAuthError, onClose }: RedisServerDialogProps) {
  const [view, setView] = useState<(typeof VIEWS)[number]['id']>('info');
  useReturnFocus();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card redis-server-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Redis server">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span>Redis Server</span>
            <div role="tablist" style={{ display: 'flex', gap: 4 }}>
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
        {view === 'info' && <ServerInfo onAuthError={onAuthError} />}
        {view === 'memory' && <RedisMemory db={db} onOpenKey={onOpenKey} onAuthError={onAuthError} />}
        {view === 'slowlog' && <RedisSlowLog onAuthError={onAuthError} />}
      </div>
    </div>
  );
}

function ServerInfo({ onAuthError }: { onAuthError: () => void }) {
  const [info, setInfo] = useState<RedisInfoResponse | null>(null);
  const [section, setSection] = useState('server');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setInfo(await fetchRedisInfo());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onAuthError();
      else setError(err instanceof Error ? err.message : 'Failed to load INFO.');
    } finally {
      setLoading(false);
    }
  }, [onAuthError]);

  useEffect(() => void load(), [load]);

  const sections = Object.keys(info?.sections ?? {});
  const shown = sections.includes(section) ? section : sections[0];

  return (
    <>
      <div className="redis-info-tabs">
        {sections.map((sec) => (
          <button key={sec} type="button" className={`redis-info-tab${shown === sec ? ' active' : ''}`} onClick={() => setSection(sec)}>
            {sec}
          </button>
        ))}
        <button type="button" className="btn redis-server-btn" style={{ marginLeft: 'auto' }} onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {error && <div className="inline-banner error">{error}</div>}
      <div className="redis-info-body">
        {loading && !info ? (
          <div className="results-empty">Loading INFO…</div>
        ) : (
          <table className="redis-kv-table dg-redis-table">
            <thead>
              <tr>
                <th style={{ width: '42%' }}>Metric</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(info?.sections[shown] ?? {}).map(([k, v]) => (
                <tr key={k}>
                  <td className="status-mono" style={{ color: 'var(--text-secondary)' }}>{k}</td>
                  <td className="status-mono">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
