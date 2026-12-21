import { useEffect, useState } from 'react';
import { deleteRedisKeysByRegex } from '../api';
import type { RedisDeleteByRegexResponse, RedisKeyType } from '../types';
import { CloseIcon, SearchIcon, TrashIcon } from './Icons';

interface RedisBulkDeleteModalProps {
  db: number;
  initialRegex?: string;
  initialScanPattern?: string;
  autoPreview?: boolean;
  onDeleted: (res: RedisDeleteByRegexResponse) => void;
  onAuthError: () => void;
  onClose: () => void;
}

const REGEX_PRESETS = [
  '^session:.*',
  '^cache:.*',
  ':tmp$',
  '^[a-z]+:[0-9]+$',
];

function formatShortTTL(ttl: number): string {
  if (ttl < 0) return '—';
  if (ttl < 60) return `${ttl}s`;
  if (ttl < 3600) return `${Math.floor(ttl / 60)}m`;
  if (ttl < 86400) return `${Math.floor(ttl / 3600)}h`;
  return `${Math.floor(ttl / 86400)}d`;
}

function keyTypeShort(t: RedisKeyType | string): string {
  switch (t) {
    case 'string': return 'STR';
    case 'hash': return 'HASH';
    case 'list': return 'LIST';
    case 'set': return 'SET';
    case 'zset': return 'ZSET';
    case 'stream': return 'STRM';
    default: return t.toUpperCase().slice(0, 4);
  }
}

export function RedisBulkDeleteModal({
  db,
  initialRegex = '',
  initialScanPattern = '*',
  autoPreview = false,
  onDeleted,
  onAuthError,
  onClose,
}: RedisBulkDeleteModalProps) {
  const [regex, setRegex] = useState(initialRegex);
  const [scanPattern, setScanPattern] = useState(initialScanPattern || '*');
  const [caseInsensitive, setCaseInsensitive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RedisDeleteByRegexResponse | null>(null);
  const [previewSig, setPreviewSig] = useState('');
  const [doneResult, setDoneResult] = useState<RedisDeleteByRegexResponse | null>(null);

  const currentSig = `${regex}\u0000${scanPattern}\u0000${caseInsensitive}`;
  const isPreviewFresh = preview !== null && previewSig === currentSig;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const runPreview = async (rx = regex, sp = scanPattern, ci = caseInsensitive) => {
    if (!rx.trim()) {
      setError('Enter a regex pattern to preview matching keys.');
      return;
    }
    // Fast client-side regex syntax check before hitting Redis.
    try {
      // eslint-disable-next-line no-new
      new RegExp(rx, ci ? 'i' : '');
    } catch (err) {
      setError(`Invalid regex: ${err instanceof Error ? err.message : 'syntax error'}`);
      return;
    }

    setLoading(true);
    setError(null);
    setDoneResult(null);
    try {
      const res = await deleteRedisKeysByRegex({
        regex: rx,
        scanPattern: sp.trim() || '*',
        caseInsensitive: ci,
        dryRun: true,
      });
      setPreview(res);
      setPreviewSig(`${rx}\u0000${sp}\u0000${ci}`);
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      if (status === 401) {
        onAuthError();
        return;
      }
      setError(err instanceof Error ? err.message : 'Dry-run scan failed.');
      setPreview(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (autoPreview && initialRegex.trim()) {
      void runPreview(initialRegex, initialScanPattern || '*', false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConfirmDelete = async () => {
    if (!isPreviewFresh || !preview || preview.matchedCount === 0 || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await deleteRedisKeysByRegex({
        regex,
        scanPattern: scanPattern.trim() || '*',
        caseInsensitive,
        dryRun: false,
      });
      setDoneResult(res);
      setPreview(null);
      setPreviewSig('');
      onDeleted(res);
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      if (status === 401) {
        onAuthError();
        return;
      }
      setError(err instanceof Error ? err.message : 'Bulk delete failed.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card redis-bulk-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Delete Redis Keys by Regex"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <TrashIcon size={13} />
            <span>Delete Redis Keys by Regex (db{db})</span>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-ghost dg-tb-btn"
            onClick={onClose}
            aria-label="Close"
          >
            <CloseIcon size={12} />
          </button>
        </div>

        <form
          className="redis-bulk-body"
          onSubmit={(e) => {
            e.preventDefault();
            void runPreview();
          }}
        >
          <div className="redis-bulk-grid">
            <label className="ds-label" htmlFor="rbd-regex">
              Regex Pattern
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                id="rbd-regex"
                type="text"
                className="ds-input status-mono"
                style={{ flex: 1 }}
                placeholder="e.g. ^cache:tmp:[0-9]+$"
                value={regex}
                onChange={(e) => setRegex(e.target.value)}
                autoFocus
              />
              <label className="redis-bulk-ci" title="Case-insensitive regex (?i)">
                <input
                  type="checkbox"
                  checked={caseInsensitive}
                  onChange={(e) => setCaseInsensitive(e.target.checked)}
                />
                <span>Ignore case</span>
              </label>
            </div>

            <span className="ds-label" />
            <div className="redis-preset-row">
              {REGEX_PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="redis-preset-chip"
                  onClick={() => setRegex(p)}
                >
                  {p}
                </button>
              ))}
            </div>

            <label className="ds-label" htmlFor="rbd-scan">
              SCAN Glob
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                id="rbd-scan"
                type="text"
                className="ds-input status-mono"
                style={{ flex: 1 }}
                placeholder="* (optional pre-filter for faster SCAN)"
                value={scanPattern}
                onChange={(e) => setScanPattern(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                style={{ height: 29, padding: '0 12px', whiteSpace: 'nowrap' }}
                disabled={loading || deleting}
              >
                <SearchIcon size={12} />
                <span>{loading ? 'Scanning…' : 'Preview Matches'}</span>
              </button>
            </div>
          </div>

          {error && <div className="inline-banner error">{error}</div>}

          {doneResult && (
            <div className="inline-banner success">
              Deleted <strong>{doneResult.deletedCount}</strong> key(s) via non-blocking{' '}
              <code>UNLINK</code> in {doneResult.durationMs.toFixed(1)} ms · dbSize now{' '}
              <strong>{doneResult.dbSize}</strong>.
            </div>
          )}

          {preview && (
            <div className="redis-bulk-preview">
              <div className="redis-bulk-summary">
                <span>
                  Matched <strong>{preview.matchedCount}</strong> key(s)
                  {preview.truncated ? ' (capped)' : ''} · Scanned {preview.scannedCount} in{' '}
                  {preview.durationMs.toFixed(1)} ms
                </span>
                {!isPreviewFresh && (
                  <span className="redis-stale-pill">Pattern changed — re-run Preview</span>
                )}
              </div>

              {preview.matchedCount === 0 ? (
                <div className="results-empty" style={{ minHeight: 96 }}>
                  No keys matched <code>{preview.regex}</code>.
                </div>
              ) : (
                <div className="redis-bulk-table-wrap">
                  <table className="redis-kv-table">
                    <thead>
                      <tr>
                        <th style={{ width: 64 }}>Type</th>
                        <th>Key</th>
                        <th style={{ width: 72, textAlign: 'right' }}>TTL</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.sampleKeys.map((k) => (
                        <tr key={k.key}>
                          <td>
                            <span className={`redis-type-badge redis-t-${k.type}`}>
                              {keyTypeShort(k.type)}
                            </span>
                          </td>
                          <td className="status-mono">{k.key}</td>
                          <td className="status-mono" style={{ textAlign: 'right', color: 'var(--text-muted)' }}>
                            {formatShortTTL(k.ttl)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {preview.matchedCount > preview.sampleKeys.length && (
                    <div className="lf-empty">
                      Showing first {preview.sampleKeys.length} of {preview.matchedCount} matched keys.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {!preview && !doneResult && !error && (
            <div className="redis-bulk-hint">
              Safe production scan: uses <code>SCAN</code> (never <code>KEYS *</code>) for dry-run
              preview, then deletes matched keys in 500-key batches with non-blocking{' '}
              <code>UNLINK</code>.
            </div>
          )}
        </form>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {isPreviewFresh && preview && preview.matchedCount > 0 && (
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Non-blocking UNLINK · irreversible
              </span>
            )}
            <button
              type="button"
              className="btn btn-danger"
              disabled={!isPreviewFresh || !preview || preview.matchedCount === 0 || deleting}
              onClick={() => void handleConfirmDelete()}
            >
              <TrashIcon size={12} />
              <span>
                {deleting
                  ? 'Deleting…'
                  : isPreviewFresh && preview && preview.matchedCount > 0
                    ? `Delete ${preview.matchedCount} Keys (UNLINK)`
                    : 'Delete Keys (UNLINK)'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
