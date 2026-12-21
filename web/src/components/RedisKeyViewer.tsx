import { useEffect, useState } from 'react';
import type { RedisKeyDetail, RedisMutateKeyPayload } from '../types';
import {
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  PlusIcon,
  RefreshIcon,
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
  const [ttlDraft, setTtlDraft] = useState('');
  const [editingTTL, setEditingTTL] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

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
    setStrDraft(detail?.stringValue ?? '');
    setTtlDraft(detail && detail.ttl >= 0 ? String(detail.ttl) : '');
    setEditingTTL(false);
    setRenaming(false);
    setRenameDraft(detail?.key ?? '');
    setEditHashField(null);
    setEditListIdx(null);
  }, [detail?.key, detail?.stringValue, detail?.ttl]);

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
          <span style={{ fontSize: 11 }}>
            or click + to create a new key, or run commands in the CLI console below.
          </span>
        </div>
      </div>
    );
  }

  const handleSaveTTL = async () => {
    const trimmed = ttlDraft.trim();
    const parsed = trimmed === '' || trimmed === '-1' ? -1 : Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed === 0 || parsed < -1) return;
    await onMutate({ key: detail.key, op: 'set_ttl', ttl: parsed });
    setEditingTTL(false);
  };

  const handleFormatJSON = (pretty: boolean) => {
    try {
      const parsed = JSON.parse(strDraft);
      setStrDraft(pretty ? JSON.stringify(parsed, null, 2) : JSON.stringify(parsed));
    } catch {
      // Ignore invalid JSON.
    }
  };

  const isJSON = detail.type === 'string' && !detail.isBinary && tryDetectJSON(strDraft);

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
                style={{ width: 220, height: 22, fontSize: 11.5, fontFamily: 'var(--font-mono)' }}
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                autoFocus
              />
              <button
                type="submit"
                className="btn btn-primary"
                style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
                disabled={saving}
              >
                Rename
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                style={{ width: 20, height: 20 }}
                onClick={() => setRenaming(false)}
              >
                <CloseIcon size={10} />
              </button>
            </form>
          ) : (
            <>
              <span className="redis-key-name" title={detail.key}>
                {detail.key}
              </span>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                style={{ width: 22, height: 22 }}
                title="Rename key"
                aria-label="Rename key"
                onClick={() => {
                  setRenameDraft(detail.key);
                  setRenaming(true);
                }}
              >
                <EditIcon size={11} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                style={{ width: 22, height: 22 }}
                title="Copy key name"
                onClick={() => void navigator.clipboard?.writeText(detail.key).catch(() => {})}
              >
                <CopyIcon size={11} />
              </button>
            </>
          )}
        </div>

        <div className="redis-viewer-actions">
          {editingTTL ? (
            <form
              className="redis-ttl-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveTTL();
              }}
            >
              <input
                type="text"
                className="input"
                style={{ width: 74, height: 22, fontSize: 11 }}
                placeholder="sec / -1"
                value={ttlDraft}
                onChange={(e) => setTtlDraft(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn btn-primary" style={{ height: 22, padding: '0 6px' }} disabled={saving}>
                Set
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                style={{ width: 20, height: 20 }}
                onClick={() => setEditingTTL(false)}
              >
                <CloseIcon size={10} />
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="btn"
              style={{ height: 22, fontSize: 11 }}
              onClick={() => setEditingTTL(true)}
              title="Click to edit TTL (seconds, or -1 to persist)"
            >
              <ClockIcon size={11} />
              <span>{detail.ttl < 0 ? 'TTL: No limit' : `TTL: ${detail.ttl}s`}</span>
            </button>
          )}

          {detail.encoding && (
            <span className="value-type-badge" title="Redis internal encoding">
              {detail.encoding}
            </span>
          )}
          <span className="status-mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            {detail.size} {detail.type === 'string' ? 'B' : 'items'}
            {detail.truncated ? ' (capped)' : ''}
          </span>

          <button
            type="button"
            className="btn btn-icon btn-ghost"
            style={{ width: 22, height: 22 }}
            onClick={onRefresh}
            disabled={loading}
            title="Refresh key"
          >
            <RefreshIcon size={12} />
          </button>
          <button
            type="button"
            className="btn btn-icon btn-danger"
            style={{ width: 22, height: 22 }}
            onClick={() => void onDelete(detail.key)}
            disabled={saving}
            title="Delete key"
          >
            <TrashIcon size={11} />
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

      <div className="redis-viewer-body">
        {detail.type === 'string' && (
          <div className="redis-string-editor">
            <div className="redis-subtoolbar">
              <div style={{ display: 'flex', gap: 5 }}>
                {isJSON && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 22, fontSize: 11 }}
                      onClick={() => handleFormatJSON(true)}
                    >
                      Format JSON
                    </button>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 22, fontSize: 11 }}
                      onClick={() => handleFormatJSON(false)}
                    >
                      Minify
                    </button>
                  </>
                )}
                {detail.isBinary && (
                  <span className="truncated-badge">Binary (hex preview, read-only)</span>
                )}
              </div>
              {!detail.isBinary && (
                <button
                  type="button"
                  className="btn btn-execute"
                  style={{ height: 22 }}
                  disabled={saving}
                  onClick={() =>
                    void onMutate({ key: detail.key, type: 'string', op: 'set', value: strDraft })
                  }
                >
                  <CheckIcon size={11} />
                  <span>{saving ? 'Saving…' : 'Save'}</span>
                </button>
              )}
            </div>
            <textarea
              className="value-editor-textarea"
              value={strDraft}
              readOnly={detail.isBinary}
              onChange={(e) => setStrDraft(e.target.value)}
            />
          </div>
        )}

        {detail.type === 'hash' && (
          <div className="redis-collection">
            <form
              className="redis-add-bar"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newHashField) return;
                void onMutate({
                  key: detail.key,
                  op: 'hset',
                  field: newHashField,
                  value: newHashValue,
                }).then(() => {
                  setNewHashField('');
                  setNewHashValue('');
                });
              }}
            >
              <input
                className="input"
                style={{ maxWidth: 200, height: 24 }}
                placeholder="Field"
                value={newHashField}
                onChange={(e) => setNewHashField(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1, height: 24 }}
                placeholder="Value"
                value={newHashValue}
                onChange={(e) => setNewHashValue(e.target.value)}
              />
              <button type="submit" className="btn btn-execute" disabled={saving || !newHashField}>
                <PlusIcon size={11} />
                <span>Add Field</span>
              </button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table">
                <thead>
                  <tr>
                    <th style={{ width: '32%' }}>Field</th>
                    <th>Value</th>
                    <th style={{ width: 92 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.hashEntries ?? []).map((entry) => (
                    <tr key={entry.field}>
                      <td className="status-mono">{entry.field}</td>
                      <td className="status-mono">
                        {editHashField === entry.field ? (
                          <input
                            className="input"
                            style={{ height: 22 }}
                            value={editHashValue}
                            onChange={(e) => setEditHashValue(e.target.value)}
                            autoFocus
                          />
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
                              style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                              onClick={() => {
                                void onMutate({
                                  key: detail.key,
                                  op: 'hset',
                                  field: entry.field,
                                  value: editHashValue,
                                }).then(() => setEditHashField(null));
                              }}
                            >
                              Save
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn"
                              style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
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
                            onClick={() =>
                              void onMutate({ key: detail.key, op: 'hdel', field: entry.field })
                            }
                            title="Delete field"
                          >
                            <TrashIcon size={10} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {detail.type === 'list' && (
          <div className="redis-collection">
            <div className="redis-add-bar">
              <input
                className="input"
                style={{ flex: 1, height: 24 }}
                placeholder="New element value"
                value={newListValue}
                onChange={(e) => setNewListValue(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() =>
                  void onMutate({ key: detail.key, op: 'lpush', value: newListValue }).then(() =>
                    setNewListValue(''),
                  )
                }
              >
                + LPush
              </button>
              <button
                type="button"
                className="btn btn-execute"
                disabled={saving}
                onClick={() =>
                  void onMutate({ key: detail.key, op: 'rpush', value: newListValue }).then(() =>
                    setNewListValue(''),
                  )
                }
              >
                + RPush
              </button>
            </div>
            <div className="redis-table-wrap">
              <table className="redis-kv-table">
                <thead>
                  <tr>
                    <th style={{ width: 64 }}>#</th>
                    <th>Value</th>
                    <th style={{ width: 92 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.listEntries ?? []).map((entry) => (
                    <tr key={entry.index}>
                      <td className="status-mono" style={{ color: 'var(--text-muted)' }}>
                        {entry.index}
                      </td>
                      <td className="status-mono">
                        {editListIdx === entry.index ? (
                          <input
                            className="input"
                            style={{ height: 22 }}
                            value={editListValue}
                            onChange={(e) => setEditListValue(e.target.value)}
                            autoFocus
                          />
                        ) : (
                          entry.value
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {editListIdx === entry.index ? (
                            <button
                              type="button"
                              className="btn btn-execute"
                              style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                              onClick={() =>
                                void onMutate({
                                  key: detail.key,
                                  op: 'lset',
                                  index: entry.index,
                                  value: editListValue,
                                }).then(() => setEditListIdx(null))
                              }
                            >
                              Save
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn"
                              style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                              onClick={() => {
                                setEditListIdx(entry.index);
                                setEditListValue(entry.value);
                              }}
                            >
                              Edit
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-icon btn-danger"
                            style={{ width: 20, height: 20 }}
                            onClick={() =>
                              void onMutate({
                                key: detail.key,
                                op: 'lrem_index',
                                index: entry.index,
                              })
                            }
                            title="Remove element"
                          >
                            <TrashIcon size={10} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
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
                void onMutate({ key: detail.key, op: 'sadd', value: newSetMember }).then(() =>
                  setNewSetMember(''),
                );
              }}
            >
              <input
                className="input"
                style={{ flex: 1, height: 24 }}
                placeholder="New member"
                value={newSetMember}
                onChange={(e) => setNewSetMember(e.target.value)}
              />
              <button type="submit" className="btn btn-execute" disabled={saving || !newSetMember}>
                <PlusIcon size={11} />
                <span>Add Member</span>
              </button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th style={{ width: 56 }}>Del</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.setMembers ?? []).map((member) => (
                    <tr key={member}>
                      <td className="status-mono">{member}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-icon btn-danger"
                          style={{ width: 20, height: 20 }}
                          onClick={() =>
                            void onMutate({ key: detail.key, op: 'srem', value: member })
                          }
                          title="Remove member"
                        >
                          <TrashIcon size={10} />
                        </button>
                      </td>
                    </tr>
                  ))}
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
                void onMutate({
                  key: detail.key,
                  op: 'zadd',
                  score: newZScore || '0',
                  value: newZMember,
                }).then(() => {
                  setNewZMember('');
                  setNewZScore('0');
                });
              }}
            >
              <input
                className="input"
                style={{ width: 96, height: 24 }}
                placeholder="Score"
                value={newZScore}
                onChange={(e) => setNewZScore(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1, height: 24 }}
                placeholder="Member"
                value={newZMember}
                onChange={(e) => setNewZMember(e.target.value)}
              />
              <button type="submit" className="btn btn-execute" disabled={saving || !newZMember}>
                <PlusIcon size={11} />
                <span>Add Member</span>
              </button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table">
                <thead>
                  <tr>
                    <th style={{ width: 120 }}>Score</th>
                    <th>Member</th>
                    <th style={{ width: 56 }}>Del</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.zsetEntries ?? []).map((entry) => (
                    <tr key={entry.member}>
                      <td className="status-mono" style={{ color: 'var(--syntax-number)' }}>
                        {entry.score}
                      </td>
                      <td className="status-mono">{entry.member}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-icon btn-danger"
                          style={{ width: 20, height: 20 }}
                          onClick={() =>
                            void onMutate({ key: detail.key, op: 'zrem', value: entry.member })
                          }
                          title="Remove member"
                        >
                          <TrashIcon size={10} />
                        </button>
                      </td>
                    </tr>
                  ))}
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
                void onMutate({
                  key: detail.key,
                  op: 'xadd',
                  hashEntries: [{ field: streamField.trim(), value: streamValue }],
                }).then(() => {
                  setStreamField('');
                  setStreamValue('');
                });
              }}
            >
              <input
                className="input"
                style={{ maxWidth: 180, height: 24 }}
                placeholder="Field (e.g. action)"
                value={streamField}
                onChange={(e) => setStreamField(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1, height: 24 }}
                placeholder="Value"
                value={streamValue}
                onChange={(e) => setStreamValue(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-execute"
                disabled={saving || !streamField.trim()}
              >
                <PlusIcon size={11} />
                <span>XADD</span>
              </button>
            </form>
            <div className="redis-table-wrap">
              <table className="redis-kv-table">
                <thead>
                  <tr>
                    <th style={{ width: 180 }}>Entry ID</th>
                    <th>Fields (JSON)</th>
                    <th style={{ width: 56 }}>Del</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.streamEntries ?? []).map((entry) => (
                    <tr key={entry.id}>
                      <td className="status-mono" style={{ color: 'var(--syntax-type)' }}>
                        {entry.id}
                      </td>
                      <td className="status-mono" style={{ color: 'var(--syntax-string)' }}>
                        {JSON.stringify(entry.fields)}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-icon btn-danger"
                          style={{ width: 20, height: 20 }}
                          title="Delete stream entry (XDEL)"
                          onClick={() =>
                            void onMutate({ key: detail.key, op: 'xdel', field: entry.id })
                          }
                        >
                          <TrashIcon size={10} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
