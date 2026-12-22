import { useEffect, useMemo, useRef, useState } from 'react';
import type { RedisKeyDetail, RedisMutateKeyPayload } from '../types';
import {
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  TrashIcon,
} from './Icons';

interface RedisKeyViewerProps {
  detail: RedisKeyDetail | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  notice: string | null;
  onRefresh: () => void;
  onMutate: (payload: RedisMutateKeyPayload) => Promise<void>;
  onDelete: (key: string) => Promise<void>;
  onDismissNotice: () => void;
  onDismissError: () => void;
}

const TTL_PRESETS: Array<{ label: string; ttl: number }> = [
  { label: '60s', ttl: 60 },
  { label: '5m', ttl: 300 },
  { label: '1h', ttl: 3600 },
  { label: '24h', ttl: 86400 },
  { label: '7d', ttl: 604800 },
  { label: 'Persist', ttl: -1 },
];

function tryDetectJSON(text: string): boolean {
  const t = text.trim();
  if (!t || (t[0] !== '{' && t[0] !== '[')) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

function byteLengthUTF8(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

function toHexDump(text: string): string {
  const bytes = new TextEncoder().encode(text.slice(0, 4096));
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const chunk = bytes.slice(i, i + 16);
    const offset = i.toString(16).padStart(6, '0');
    const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, '0'))
      .join(' ')
      .padEnd(47, ' ');
    const ascii = Array.from(chunk, (b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${offset}  ${hex}  |${ascii}|`);
  }
  return lines.join('\n') || '(empty)';
}

export function RedisKeyViewer({
  detail,
  loading,
  saving,
  error,
  notice,
  onRefresh,
  onMutate,
  onDelete,
  onDismissNotice,
  onDismissError,
}: RedisKeyViewerProps) {
  const [strDraft, setStrDraft] = useState('');
  const [strViewMode, setStrViewMode] = useState<'raw' | 'pretty' | 'hex'>('raw');
  const [ttlDraft, setTtlDraft] = useState('');
  const [showTTLPopover, setShowTTLPopover] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [collFilter, setCollFilter] = useState('');
  const ttlRef = useRef<HTMLDivElement | null>(null);

  // Stream XADD state
  const [streamField, setStreamField] = useState('');
  const [streamValue, setStreamValue] = useState('');

  // Hash add/edit state
  const [newHashField, setNewHashField] = useState('');
  const [newHashValue, setNewHashValue] = useState('');
  const [editHashField, setEditHashField] = useState<string | null>(null);
  const [editHashValue, setEditHashValue] = useState('');

  // List add/edit state
  const [newListValue, setNewListValue] = useState('');
  const [editListIdx, setEditListIdx] = useState<number | null>(null);
  const [editListValue, setEditListValue] = useState('');

  // Set add state
  const [newSetMember, setNewSetMember] = useState('');

  // ZSet add/edit state
  const [newZMember, setNewZMember] = useState('');
  const [newZScore, setNewZScore] = useState('0');

  useEffect(() => {
    const raw = detail?.stringValue ?? '';
    setStrDraft(raw);
    setStrViewMode(detail?.isBinary ? 'hex' : 'raw');
    setTtlDraft(detail && detail.ttl >= 0 ? String(detail.ttl) : '');
    setShowTTLPopover(false);
    setRenaming(false);
    setRenameDraft(detail?.key ?? '');
    setCollFilter('');
    setEditHashField(null);
    setEditListIdx(null);
  }, [detail?.key, detail?.stringValue, detail?.ttl, detail?.isBinary]);

  useEffect(() => {
    if (!showTTLPopover) return;
    const onDown = (e: MouseEvent) => {
      if (ttlRef.current && !ttlRef.current.contains(e.target as Node)) setShowTTLPopover(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowTTLPopover(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [showTTLPopover]);

  const isJSON = useMemo(
    () => Boolean(detail?.type === 'string' && !detail.isBinary && tryDetectJSON(strDraft)),
    [detail?.type, detail?.isBinary, strDraft],
  );

  const prettyJSONText = useMemo(() => {
    if (!isJSON) return '';
    try {
      return JSON.stringify(JSON.parse(strDraft), null, 2);
    } catch {
      return strDraft;
    }
  }, [isJSON, strDraft]);

  if (loading && !detail) {
    return (
      <div className="redis-viewer">
        <div className="results-empty">
          <span className="spinner" style={{ width: 18, height: 18 }} />
          <span>Loading key…</span>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="redis-viewer">
        <div className="results-empty">
          <span>Select a Redis key from the explorer</span>
          <span style={{ fontSize: 12 }}>
            or press + to create a key, 🗑 to delete keys by regex, or run commands below.
          </span>
        </div>
      </div>
    );
  }

  const handleApplyTTL = async (ttl: number) => {
    await onMutate({ key: detail.key, op: 'set_ttl', ttl });
    setShowTTLPopover(false);
  };

  const handleSaveCustomTTL = async () => {
    const trimmed = ttlDraft.trim();
    const parsed = trimmed === '' || trimmed === '-1' ? -1 : Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed === 0 || parsed < -1) return;
    await handleApplyTTL(parsed);
  };

  // Saving the start of a value would drop the rest of it.
  const readOnlyValue = Boolean(detail.isBinary || detail.truncated);

  const handleSaveString = () => {
    if (readOnlyValue || saving) return;
    void onMutate({ key: detail.key, type: 'string', op: 'set', value: strDraft });
  };

  const keyParts = detail.key.split(':');
  const needle = collFilter.trim().toLowerCase();
  const isCollection =
    detail.type === 'hash' ||
    detail.type === 'list' ||
    detail.type === 'set' ||
    detail.type === 'zset' ||
    detail.type === 'stream';

  const filteredHash = (detail.hashEntries ?? []).filter(
    (e) => !needle || e.field.toLowerCase().includes(needle) || e.value.toLowerCase().includes(needle),
  );
  const filteredList = (detail.listEntries ?? []).filter(
    (e) => !needle || e.value.toLowerCase().includes(needle) || String(e.index).includes(needle),
  );
  const filteredSet = (detail.setMembers ?? []).filter(
    (m) => !needle || m.toLowerCase().includes(needle),
  );
  const filteredZSet = (detail.zsetEntries ?? []).filter(
    (e) => !needle || e.member.toLowerCase().includes(needle) || e.score.toLowerCase().includes(needle),
  );
  const filteredStream = (detail.streamEntries ?? []).filter(
    (e) => !needle || e.id.toLowerCase().includes(needle) || JSON.stringify(e.fields).toLowerCase().includes(needle),
  );

  return (
    <div className="redis-viewer">
      <div className="redis-viewer-header">
        <div className="redis-viewer-title">
          <span className={`redis-type-badge redis-t-${detail.type}`}>
            {detail.type.toUpperCase()}
          </span>
          {renaming ? (
            <form
              className="redis-rename-form"
              onSubmit={(e) => {
                e.preventDefault();
                const next = renameDraft.trim();
                if (!next || next === detail.key) {
                  setRenaming(false);
                  return;
                }
                void onMutate({ key: detail.key, op: 'rename', newKey: next }).then(() =>
                  setRenaming(false),
                );
              }}
            >
              <input
                type="text"
                className="input"
                style={{ width: 240, height: 24, fontSize: 12.5, fontFamily: 'var(--font-mono)' }}
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn btn-primary" style={{ height: 24, padding: '0 8px' }} disabled={saving}>
                Rename
              </button>
              <button type="button" className="btn btn-icon btn-ghost dg-tb-btn" onClick={() => setRenaming(false)}>
                <CloseIcon size={11} />
              </button>
            </form>
          ) : (
            <>
              <div className="redis-key-breadcrumb" title={detail.key}>
                {keyParts.map((seg, i) => (
                  <span key={`${seg}-${i}`}>
                    {i > 0 && <span className="redis-key-sep">:</span>}
                    <span className={i === keyParts.length - 1 ? 'redis-key-leaf' : 'redis-key-ns'}>
                      {seg}
                    </span>
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                title="Rename key"
                aria-label="Rename key"
                onClick={() => {
                  setRenameDraft(detail.key);
                  setRenaming(true);
                }}
              >
                <EditIcon size={12} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                title="Copy key name"
                onClick={() => void navigator.clipboard?.writeText(detail.key).catch(() => {})}
              >
                <CopyIcon size={12} />
              </button>
            </>
          )}
        </div>

        <div className="redis-viewer-actions">
          <div className="redis-ttl-wrap" ref={ttlRef}>
            <button
              type="button"
              className="btn"
              style={{ height: 24, fontSize: 12 }}
              onClick={() => setShowTTLPopover((v) => !v)}
              title="Edit TTL or pick preset"
            >
              <ClockIcon size={12} />
              <span>{detail.ttl < 0 ? 'TTL: No limit' : `TTL: ${detail.ttl}s`}</span>
            </button>
            {showTTLPopover && (
              <div className="redis-ttl-popover" role="dialog" aria-label="TTL Presets">
                <div className="redis-ttl-presets">
                  {TTL_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      className="btn"
                      style={{ height: 24, fontSize: 11.5 }}
                      disabled={saving}
                      onClick={() => void handleApplyTTL(p.ttl)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <form
                  className="redis-ttl-custom"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSaveCustomTTL();
                  }}
                >
                  <input
                    type="text"
                    className="ds-input status-mono"
                    style={{ height: 26, flex: 1 }}
                    placeholder="Seconds (-1 persist)"
                    value={ttlDraft}
                    onChange={(e) => setTtlDraft(e.target.value)}
                    autoFocus
                  />
                  <button type="submit" className="btn btn-primary" style={{ height: 26 }} disabled={saving}>
                    Set
                  </button>
                </form>
              </div>
            )}
          </div>

          {detail.encoding && (
            <span className="value-type-badge" title="Redis internal encoding">
              {detail.encoding}
            </span>
          )}
          <span className="status-mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {detail.size} {detail.type === 'string' ? 'B' : 'items'}
            {detail.truncated ? ' (capped)' : ''}
          </span>

          <button
            type="button"
            className="btn btn-icon btn-ghost dg-tb-btn"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh key"
          >
            <RefreshIcon size={13} />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-danger dg-tb-btn"
            onClick={() => void onDelete(detail.key)}
            disabled={saving}
            title="Delete key"
          >
            <TrashIcon size={12} />
          </button>
        </div>
      </div>

      {error && (
        <div className="inline-banner error">
          <span style={{ flex: 1 }}>{error}</span>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onDismissError}>
            <CloseIcon size={11} />
          </button>
        </div>
      )}
      {notice && (
        <div className="inline-banner success">
          <span style={{ flex: 1 }}>{notice}</span>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onDismissNotice}>
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {isCollection && (
        <div className="redis-coll-filter-bar">
          <SearchIcon size={12} />
          <input
            type="text"
            className="grid-sql-filter-input"
            placeholder={`Filter ${detail.type} entries…`}
            value={collFilter}
            onChange={(e) => setCollFilter(e.target.value)}
          />
          {collFilter && (
            <button
              type="button"
              className="grid-filter-clear"
              onClick={() => setCollFilter('')}
              aria-label="Clear filter"
            >
              <CloseIcon size={10} />
            </button>
          )}
        </div>
      )}

      <div className="redis-viewer-body">
        {detail.type === 'string' && (
          <div className="redis-string-editor">
            <div className="redis-subtoolbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div className="redis-view-toggle">
                  <button
                    type="button"
                    className={`redis-view-btn${strViewMode === 'raw' ? ' active' : ''}`}
                    onClick={() => setStrViewMode('raw')}
                  >
                    Raw
                  </button>
                  {isJSON && (
                    <button
                      type="button"
                      className={`redis-view-btn${strViewMode === 'pretty' ? ' active' : ''}`}
                      onClick={() => setStrViewMode('pretty')}
                    >
                      JSON
                    </button>
                  )}
                  <button
                    type="button"
                    className={`redis-view-btn${strViewMode === 'hex' ? ' active' : ''}`}
                    onClick={() => setStrViewMode('hex')}
                  >
                    Hex
                  </button>
                </div>

                {isJSON && (
                  <span className="edit-badge editable" style={{ fontSize: 10.5, height: 20 }}>
                    Valid JSON
                  </span>
                )}
                {detail.isBinary && (
                  <span className="truncated-badge">Binary (read-only)</span>
                )}
                {detail.truncated && (
                  <span className="truncated-badge">
                    First 1 MB of {(detail.size / 1048576).toFixed(1)} MB (read-only)
                  </span>
                )}
                <span className="status-mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {byteLengthUTF8(strDraft)} B · {strDraft.length} ch
                </span>
              </div>
              {!readOnlyValue && (
                <div style={{ display: 'flex', gap: 5 }}>
                  {isJSON && (
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 24, fontSize: 11.5 }}
                      onClick={() => {
                        try {
                          setStrDraft(JSON.stringify(JSON.parse(strDraft), null, 2));
                          setStrViewMode('raw');
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      Format
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-execute"
                    style={{ height: 24 }}
                    disabled={saving}
                    onClick={handleSaveString}
                    title="Save value (preserves existing TTL with KEEPTTL · Ctrl+S)"
                  >
                    <CheckIcon size={11} />
                    <span>{saving ? 'Saving…' : 'Save'}</span>
                  </button>
                </div>
              )}
            </div>
            {strViewMode === 'hex' ? (
              <pre className="value-editor-readonly">{toHexDump(strDraft)}</pre>
            ) : strViewMode === 'pretty' ? (
              <pre className="value-editor-readonly">{prettyJSONText}</pre>
            ) : (
              <textarea
                className="value-editor-textarea"
                style={{ fontSize: 13, lineHeight: 1.55 }}
                value={strDraft}
                readOnly={readOnlyValue}
                onChange={(e) => setStrDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    handleSaveString();
                  }
                }}
              />
            )}
          </div>
        )}

        {detail.type === 'hash' && (
          <div className="redis-collection">
            <form
              className="redis-add-bar"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newHashField) return;
                void onMutate({ key: detail.key, op: 'hset', field: newHashField, value: newHashValue }).then(() => {
                  setNewHashField('');
                  setNewHashValue('');
                });
              }}
            >
              <input className="input" style={{ maxWidth: 220, height: 26, fontSize: 12.5 }} placeholder="Field" value={newHashField} onChange={(e) => setNewHashField(e.target.value)} />
              <input className="input" style={{ flex: 1, height: 26, fontSize: 12.5 }} placeholder="Value" value={newHashValue} onChange={(e) => setNewHashValue(e.target.value)} />
              <button type="submit" className="btn btn-execute" style={{ height: 26 }} disabled={saving || !newHashField}>
                <PlusIcon size={11} />
                <span>Add Field</span>
              </button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table dg-redis-table">
                <thead>
                  <tr>
                    <th style={{ width: 42, textAlign: 'right' }}>#</th>
                    <th style={{ width: '30%' }}>Field</th>
                    <th>Value</th>
                    <th style={{ width: 92 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHash.map((entry, idx) => (
                    <tr key={entry.field}>
                      <td className="dg-rn">{idx + 1}</td>
                      <td className="status-mono">{entry.field}</td>
                      <td className="status-mono">
                        {editHashField === entry.field ? (
                          <input className="input" style={{ height: 22, fontSize: 12.5 }} value={editHashValue} onChange={(e) => setEditHashValue(e.target.value)} autoFocus />
                        ) : (
                          entry.value
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {editHashField === entry.field ? (
                            <button
                              type="button"
                              className="btn btn-execute"
                              style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                              onClick={() => void onMutate({ key: detail.key, op: 'hset', field: entry.field, value: editHashValue }).then(() => setEditHashField(null))}
                            >
                              Save
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn"
                              style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                              onClick={() => {
                                setEditHashField(entry.field);
                                setEditHashValue(entry.value);
                              }}
                            >
                              Edit
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-icon btn-danger"
                            style={{ width: 20, height: 20 }}
                            onClick={() => void onMutate({ key: detail.key, op: 'hdel', field: entry.field })}
                            title="Delete field"
                          >
                            <TrashIcon size={10} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredHash.length === 0 && (
                    <tr><td colSpan={4} className="lf-empty">No matching hash fields.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {detail.type === 'list' && (
          <div className="redis-collection">
            <div className="redis-add-bar">
              <input className="input" style={{ flex: 1, height: 26, fontSize: 12.5 }} placeholder="New element value" value={newListValue} onChange={(e) => setNewListValue(e.target.value)} />
              <button type="button" className="btn" style={{ height: 26 }} disabled={saving} onClick={() => void onMutate({ key: detail.key, op: 'lpush', value: newListValue }).then(() => setNewListValue(''))}>+ LPush</button>
              <button type="button" className="btn btn-execute" style={{ height: 26 }} disabled={saving} onClick={() => void onMutate({ key: detail.key, op: 'rpush', value: newListValue }).then(() => setNewListValue(''))}>+ RPush</button>
            </div>
            <div className="redis-table-wrap">
              <table className="redis-kv-table dg-redis-table">
                <thead>
                  <tr>
                    <th style={{ width: 56, textAlign: 'right' }}>Index</th>
                    <th>Value</th>
                    <th style={{ width: 92 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredList.map((entry) => (
                    <tr key={entry.index}>
                      <td className="dg-rn">{entry.index}</td>
                      <td className="status-mono">
                        {editListIdx === entry.index ? (
                          <input className="input" style={{ height: 22, fontSize: 12.5 }} value={editListValue} onChange={(e) => setEditListValue(e.target.value)} autoFocus />
                        ) : (
                          entry.value
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {editListIdx === entry.index ? (
                            <button type="button" className="btn btn-execute" style={{ height: 20, padding: '0 6px', fontSize: 11 }} onClick={() => void onMutate({ key: detail.key, op: 'lset', index: entry.index, value: editListValue }).then(() => setEditListIdx(null))}>Save</button>
                          ) : (
                            <button type="button" className="btn" style={{ height: 20, padding: '0 6px', fontSize: 11 }} onClick={() => { setEditListIdx(entry.index); setEditListValue(entry.value); }}>Edit</button>
                          )}
                          <button type="button" className="btn btn-icon btn-danger" style={{ width: 20, height: 20 }} onClick={() => void onMutate({ key: detail.key, op: 'lrem_index', index: entry.index })} title="Remove element"><TrashIcon size={10} /></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredList.length === 0 && (
                    <tr><td colSpan={3} className="lf-empty">No matching list elements.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {detail.type === 'set' && (
          <div className="redis-collection">
            <form
              className="redis-add-bar"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newSetMember) return;
                void onMutate({ key: detail.key, op: 'sadd', value: newSetMember }).then(() => setNewSetMember(''));
              }}
            >
              <input className="input" style={{ flex: 1, height: 26, fontSize: 12.5 }} placeholder="New member" value={newSetMember} onChange={(e) => setNewSetMember(e.target.value)} />
              <button type="submit" className="btn btn-execute" style={{ height: 26 }} disabled={saving || !newSetMember}><PlusIcon size={11} /><span>Add Member</span></button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table dg-redis-table">
                <thead>
                  <tr>
                    <th style={{ width: 42, textAlign: 'right' }}>#</th>
                    <th>Member</th>
                    <th style={{ width: 56 }}>Del</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSet.map((member, idx) => (
                    <tr key={member}>
                      <td className="dg-rn">{idx + 1}</td>
                      <td className="status-mono">{member}</td>
                      <td>
                        <button type="button" className="btn btn-icon btn-danger" style={{ width: 20, height: 20 }} onClick={() => void onMutate({ key: detail.key, op: 'srem', value: member })} title="Remove member"><TrashIcon size={10} /></button>
                      </td>
                    </tr>
                  ))}
                  {filteredSet.length === 0 && (
                    <tr><td colSpan={3} className="lf-empty">No matching set members.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {detail.type === 'zset' && (
          <div className="redis-collection">
            <form
              className="redis-add-bar"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newZMember) return;
                void onMutate({ key: detail.key, op: 'zadd', score: newZScore || '0', value: newZMember }).then(() => {
                  setNewZMember('');
                  setNewZScore('0');
                });
              }}
            >
              <input className="input" style={{ width: 96, height: 26, fontSize: 12.5 }} placeholder="Score" value={newZScore} onChange={(e) => setNewZScore(e.target.value)} />
              <input className="input" style={{ flex: 1, height: 26, fontSize: 12.5 }} placeholder="Member" value={newZMember} onChange={(e) => setNewZMember(e.target.value)} />
              <button type="submit" className="btn btn-execute" style={{ height: 26 }} disabled={saving || !newZMember}><PlusIcon size={11} /><span>Add Member</span></button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table dg-redis-table">
                <thead>
                  <tr>
                    <th style={{ width: 42, textAlign: 'right' }}>#</th>
                    <th style={{ width: 120 }}>Score</th>
                    <th>Member</th>
                    <th style={{ width: 56 }}>Del</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredZSet.map((entry, idx) => (
                    <tr key={entry.member}>
                      <td className="dg-rn">{idx + 1}</td>
                      <td className="status-mono" style={{ color: 'var(--syntax-number)' }}>{entry.score}</td>
                      <td className="status-mono">{entry.member}</td>
                      <td>
                        <button type="button" className="btn btn-icon btn-danger" style={{ width: 20, height: 20 }} onClick={() => void onMutate({ key: detail.key, op: 'zrem', value: entry.member })} title="Remove member"><TrashIcon size={10} /></button>
                      </td>
                    </tr>
                  ))}
                  {filteredZSet.length === 0 && (
                    <tr><td colSpan={4} className="lf-empty">No matching sorted set entries.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {detail.type === 'stream' && (
          <div className="redis-collection">
            <form
              className="redis-add-bar"
              onSubmit={(e) => {
                e.preventDefault();
                if (!streamField.trim()) return;
                void onMutate({ key: detail.key, op: 'xadd', hashEntries: [{ field: streamField.trim(), value: streamValue }] }).then(() => {
                  setStreamField('');
                  setStreamValue('');
                });
              }}
            >
              <input className="input" style={{ maxWidth: 180, height: 26, fontSize: 12.5 }} placeholder="Field (e.g. action)" value={streamField} onChange={(e) => setStreamField(e.target.value)} />
              <input className="input" style={{ flex: 1, height: 26, fontSize: 12.5 }} placeholder="Value" value={streamValue} onChange={(e) => setStreamValue(e.target.value)} />
              <button type="submit" className="btn btn-execute" style={{ height: 26 }} disabled={saving || !streamField.trim()}><PlusIcon size={11} /><span>XADD</span></button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table dg-redis-table">
                <thead>
                  <tr>
                    <th style={{ width: 42, textAlign: 'right' }}>#</th>
                    <th style={{ width: 185 }}>Entry ID</th>
                    <th>Fields (JSON)</th>
                    <th style={{ width: 56 }}>Del</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredStream.map((entry, idx) => (
                    <tr key={entry.id}>
                      <td className="dg-rn">{idx + 1}</td>
                      <td className="status-mono" style={{ color: 'var(--syntax-type)' }}>{entry.id}</td>
                      <td className="status-mono" style={{ color: 'var(--syntax-string)' }}>{JSON.stringify(entry.fields)}</td>
                      <td>
                        <button type="button" className="btn btn-icon btn-danger" style={{ width: 20, height: 20 }} title="Delete stream entry (XDEL)" onClick={() => void onMutate({ key: detail.key, op: 'xdel', field: entry.id })}><TrashIcon size={10} /></button>
                      </td>
                    </tr>
                  ))}
                  {filteredStream.length === 0 && (
                    <tr><td colSpan={4} className="lf-empty">No matching stream entries.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
