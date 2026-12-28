import { useEffect, useMemo, useRef, useState } from 'react';
import { buildRedisUrl } from '../api';
import { writeClipboard } from '../clipboard';
import { compareNames } from '../redisKeys';
import { isToggleClick } from '../treeClick';
import type { RedisDataSourceConfig, RedisKeySummary, RedisKeyType } from '../types';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  DockSwapIcon,
  DuplicateIcon,
  FolderIcon,
  PlayIcon,
  PlusIcon,
  RedisLogoIcon,
  RefreshIcon,
  SearchIcon,
  SettingsGearIcon,
  TrashIcon,
} from './Icons';
import { keyHint } from '../keyHint';

interface RedisKeyExplorerProps {
  db: number;
  databases: number;
  dbSize: number;
  keys: RedisKeySummary[];
  hasMore: boolean;
  loading: boolean;
  /** Keys the search looked at so far, about. */
  scanned: number;
  error: string | null;
  pattern: string;
  selectedKey: string | null;
  dataSources: RedisDataSourceConfig[];
  activeDataSourceId: string;
  hasCopiedDataSource: boolean;
  dockSide: 'left' | 'right';
  onToggleDockSide: () => void;
  onPatternChange: (pattern: string) => void;
  onSearch: (overridePattern?: string) => void;
  onStopSearch: () => void;
  onLoadMore: () => void;
  onSelectDB: (db: number) => void;
  onSelectKey: (key: string) => void;
  onDeleteKey: (key: string) => void;
  onOpenNewKey: () => void;
  onOpenBulkDelete: (initialRegex?: string, initialScanPattern?: string, autoPreview?: boolean) => void;
  onOpenInfo?: () => void;
  onOpenProperties: (dsId?: string) => void;
  onAddDataSource: () => void;
  onActivateDataSource: (ds: RedisDataSourceConfig) => void;
  onCopyDataSource: (dsId: string) => string | null;
  onPasteDataSource: () => string | null;
  onDuplicateDataSource: (dsId: string) => string | null;
  onRemoveDataSource: (dsId: string) => void;
}

interface TreeNode {
  path: string;
  label: string;
  children: Map<string, TreeNode>;
  leaf?: RedisKeySummary;
  count: number;
}

type CtxMenuState =
  | { kind: 'key'; x: number; y: number; keyName: string }
  | { kind: 'folder'; x: number; y: number; folderPath: string; count: number }
  | { kind: 'ds'; x: number; y: number; ds: RedisDataSourceConfig };

const TYPE_CHIPS: Array<{ value: RedisKeyType | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'string', label: 'STR' },
  { value: 'hash', label: 'HASH' },
  { value: 'list', label: 'LIST' },
  { value: 'set', label: 'SET' },
  { value: 'zset', label: 'ZSET' },
  { value: 'stream', label: 'STRM' },
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function keyTypeShort(t: RedisKeyType): string {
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

export function formatRedisTTL(ttl: number): string {
  if (ttl < 0) return '';
  if (ttl < 60) return `${ttl}s`;
  if (ttl < 3600) return `${Math.floor(ttl / 60)}m`;
  if (ttl < 86400) return `${Math.floor(ttl / 3600)}h`;
  return `${Math.floor(ttl / 86400)}d`;
}

function buildKeyTree(keys: RedisKeySummary[]): TreeNode {
  const root: TreeNode = { path: '', label: '', children: new Map(), count: keys.length };
  for (const item of keys) {
    const parts = item.key.split(':');
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i] || '(empty)';
      const isLast = i === parts.length - 1;
      const nodeKey = isLast ? `leaf:${item.key}` : `dir:${seg}`;
      let next = cur.children.get(nodeKey);
      if (!next) {
        next = {
          path: isLast ? item.key : parts.slice(0, i + 1).join(':'),
          label: seg,
          children: new Map(),
          count: 0,
        };
        cur.children.set(nodeKey, next);
      }
      next.count += 1;
      if (isLast) next.leaf = item;
      cur = next;
    }
  }
  return root;
}

export function RedisKeyExplorer({
  db,
  databases,
  dbSize,
  keys,
  hasMore,
  loading,
  scanned,
  error,
  pattern,
  selectedKey,
  dataSources,
  activeDataSourceId,
  hasCopiedDataSource,
  dockSide,
  onToggleDockSide,
  onPatternChange,
  onSearch,
  onStopSearch,
  onLoadMore,
  onSelectDB,
  onSelectKey,
  onDeleteKey,
  onOpenNewKey,
  onOpenBulkDelete,
  onOpenInfo,
  onOpenProperties,
  onAddDataSource,
  onActivateDataSource,
  onCopyDataSource,
  onPasteDataSource,
  onDuplicateDataSource,
  onRemoveDataSource,
}: RedisKeyExplorerProps) {
  const [viewMode, setViewMode] = useState<'tree' | 'flat'>('tree');
  const [typeFilter, setTypeFilter] = useState<RedisKeyType | 'all'>('all');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selectedDsId, setSelectedDsId] = useState<string>(activeDataSourceId);
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const flashToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 1800);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (activeDataSourceId) {
      setSelectedDsId(activeDataSourceId);
      setExpanded((prev) => {
        const next = new Set(prev);
        next.add(`ds:${activeDataSourceId}`);
        return next;
      });
    }
  }, [activeDataSourceId]);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (ctxRef.current && !ctxRef.current.contains(e.target as Node)) setCtxMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = { all: keys.length };
    for (const k of keys) {
      counts[k.type] = (counts[k.type] ?? 0) + 1;
    }
    return counts;
  }, [keys]);

  const filteredKeys = useMemo(() => {
    if (typeFilter === 'all') return keys;
    return keys.filter((k) => k.type === typeFilter);
  }, [keys, typeFilter]);

  const tree = useMemo(() => buildKeyTree(filteredKeys), [filteredKeys]);

  // Auto-expand top-level namespaces when first keys arrive.
  useEffect(() => {
    if (keys.length === 0) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (activeDataSourceId) next.add(`ds:${activeDataSourceId}`);
      if (prev.size <= 1) {
        const topDirs: string[] = [];
        for (const [k, node] of tree.children.entries()) {
          if (k.startsWith('dir:')) topDirs.push(node.path);
        }
        if (topDirs.length <= 12) {
          for (const d of topDirs) next.add(d);
        }
      }
      return next;
    });
  }, [keys.length, tree, activeDataSourceId]);

  const toggleFolder = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const clampMenu = (x: number, y: number, w = 232, h = 210) => ({
    x: Math.min(Math.max(8, x), window.innerWidth - w - 8),
    y: Math.min(Math.max(8, y), window.innerHeight - h - 8),
  });

  const handleExplorerKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const targetDsId = selectedDsId || activeDataSourceId;

    if (mod && key === 'f') {
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      return;
    }

    if (mod && key === 'c' && targetDsId && !selectedKey) {
      const selText = window.getSelection()?.toString() ?? '';
      if (!selText) {
        e.preventDefault();
        const name = onCopyDataSource(targetDsId);
        if (name) flashToast(`Copied '${name}'`);
      }
      return;
    }

    if (mod && key === 'v' && hasCopiedDataSource) {
      e.preventDefault();
      const name = onPasteDataSource();
      if (name) flashToast(`Created '${name}'`);
      return;
    }

    if (mod && key === 'd' && targetDsId && !selectedKey) {
      e.preventDefault();
      const name = onDuplicateDataSource(targetDsId);
      if (name) flashToast(`Created '${name}'`);
      return;
    }

    if ((e.shiftKey || e.altKey) && e.key === 'Enter' && targetDsId) {
      e.preventDefault();
      onOpenProperties(targetDsId);
      return;
    }

    if (e.key === 'Delete' && selectedKey) {
      e.preventDefault();
      onDeleteKey(selectedKey);
    }
  };

  const renderNode = (node: TreeNode, depth: number) => {
    const entries = Array.from(node.children.entries()).sort(([, a], [, b]) => {
      const aDir = a.leaf ? 1 : 0;
      const bDir = b.leaf ? 1 : 0;
      if (aDir !== bDir) return aDir - bDir;
      return compareNames(a.label, b.label);
    });

    return entries.map(([nodeKey, child]) => {
      if (child.leaf) {
        const item = child.leaf;
        const active = selectedKey === item.key;
        const ttlText = formatRedisTTL(item.ttl);
        return (
          <div
            key={nodeKey}
            className={`tree-row redis-key-row${active ? ' active' : ''}`}
            onClick={() => onSelectKey(item.key)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const pos = clampMenu(e.clientX, e.clientY, 224, 168);
              setCtxMenu({ kind: 'key', x: pos.x, y: pos.y, keyName: item.key });
            }}
            title={`${item.key} (${item.type}${item.ttl >= 0 ? `, TTL ${item.ttl}s` : ', persistent'})`}
          >
            <span className={`redis-type-badge redis-t-${item.type}`}>
              {keyTypeShort(item.type)}
            </span>
            <span className="tree-label">{child.label}</span>
            {ttlText && (
              <span
                className={`redis-ttl-pill${item.ttl > 0 && item.ttl <= 60 ? ' ttl-expiring' : ''}`}
                title={item.ttl > 0 && item.ttl <= 60 ? 'Expiring within 60 seconds' : `TTL: ${item.ttl}s`}
              >
                {ttlText}
              </span>
            )}
          </div>
        );
      }

      const isOpen = expanded.has(child.path);
      return (
        <div key={nodeKey}>
          <div
            className="tree-row tree-row-section"
            onClick={() => toggleFolder(child.path)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const pos = clampMenu(e.clientX, e.clientY, 232, 136);
              setCtxMenu({ kind: 'folder', x: pos.x, y: pos.y, folderPath: child.path, count: child.count });
            }}
            title={`${child.path}:* (${child.count} keys) — Right-click to delete by regex`}
          >
            <button
              type="button"
              className="chevron-btn"
              onClick={(e) => {
                e.stopPropagation();
                toggleFolder(child.path);
              }}
            >
              {isOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
            </button>
            <span className="tree-icon folder">
              <FolderIcon size={13} />
            </span>
            <span className="tree-label">{child.label}</span>
            <span className="tree-count">{child.count}</span>
          </div>
          {isOpen && (
            <div className="tree-children-indent" data-depth={depth}>
              {renderNode(child, depth + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  const dbOptions = Array.from({ length: Math.max(16, databases) }, (_, i) => i);

  return (
    <aside
      className="explorer dg-explorer"
      aria-label="Redis Key Explorer"
      tabIndex={0}
      onKeyDown={handleExplorerKeyDown}
    >
      <div className="explorer-header">
        <span>Redis Explorer</span>
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={onToggleDockSide}
          title={`Dock explorer to ${dockSide === 'right' ? 'left' : 'right'}`}
          aria-label="Swap explorer dock side"
        >
          <DockSwapIcon size={14} strokeWidth={1.25} />
        </button>
      </div>

      {/* DataGrip-style 32px toolbar */}
      <div className="dg-explorer-toolbar">
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={onOpenNewKey}
          title="Create new Redis key"
          aria-label="New Key"
        >
          <PlusIcon size={15} strokeWidth={1.25} />
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={() => onOpenProperties(selectedDsId || activeDataSourceId)}
          title="Redis Data Source Properties (Shift+Enter)"
          aria-label="Redis Properties"
        >
          <SettingsGearIcon size={15} strokeWidth={1.25} />
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={() => onSearch()}
          title="Refresh keys (SCAN)"
          disabled={loading}
        >
          <RefreshIcon size={15} strokeWidth={1.25} />
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn btn-remove"
          onClick={() => onOpenBulkDelete('', pattern && pattern !== '*' ? pattern : '*', false)}
          title="Bulk Delete Keys by Regex (SCAN + UNLINK)"
          aria-label="Bulk Delete by Regex"
        >
          <TrashIcon size={15} strokeWidth={1.25} />
        </button>
        {onOpenInfo && (
          <button
            type="button"
            className="btn btn-ghost dg-text-btn"
            onClick={onOpenInfo}
            title="Server info, slow log and memory analysis"
          >
            Server
          </button>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 3 }}>
          <select
            className="dg-quiet-select"
            value={db}
            onChange={(e) => onSelectDB(Number(e.target.value))}
            title="Select Redis logical DB index"
            aria-label="Redis database"
          >
            {dbOptions.map((idx) => (
              <option key={idx} value={idx}>
                db{idx}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="explorer-controls">
        <form
          className="redis-search-row"
          onSubmit={(e) => {
            e.preventDefault();
            onSearch();
          }}
        >
          <div className="search-box" style={{ flex: 1, minWidth: 0 }}>
            <SearchIcon size={12} />
            <input
              ref={searchInputRef}
              type="text"
              className="input"
              placeholder="SCAN glob (e.g. user:*)"
              value={pattern}
              onChange={(e) => onPatternChange(e.target.value)}
            />
            {pattern && pattern !== '*' && (
              <button
                type="button"
                className="grid-filter-clear"
                onClick={() => {
                  onPatternChange('*');
                  onSearch('*');
                }}
                aria-label="Clear pattern"
              >
                <CloseIcon size={10} />
              </button>
            )}
          </div>
          <button
            type="submit"
            className="btn"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            disabled={loading}
          >
            Scan
          </button>
        </form>

        {/* Quick type filter chips */}
        <div className="redis-type-chips">
          {TYPE_CHIPS.map((chip) => {
            const cnt = typeCounts[chip.value] ?? 0;
            const active = typeFilter === chip.value;
            if (chip.value !== 'all' && cnt === 0 && !active) return null;
            return (
              <button
                key={chip.value}
                type="button"
                className={`redis-type-chip${active ? ' active' : ''}`}
                onClick={() => setTypeFilter(chip.value)}
              >
                <span>{chip.label}</span>
                <span className="redis-chip-cnt">{cnt}</span>
              </button>
            );
          })}
        </div>

        <div className="redis-explorer-meta">
          <span className="status-mono">
            {filteredKeys.length} shown · {dbSize} total
          </span>
          <div className="redis-view-toggle">
            <button
              type="button"
              className={`redis-view-btn${viewMode === 'tree' ? ' active' : ''}`}
              onClick={() => setViewMode('tree')}
            >
              Tree
            </button>
            <button
              type="button"
              className={`redis-view-btn${viewMode === 'flat' ? ' active' : ''}`}
              onClick={() => setViewMode('flat')}
            >
              Flat
            </button>
          </div>
        </div>
      </div>

      {toast && <div className="explorer-toast">{toast}</div>}

      <div className="explorer-tree">
        {error && <div className="explorer-error">{error}</div>}

        {/* Multi-Redis Data Source roots */}
        {dataSources.map((ds) => {
          const isActive = ds.id === activeDataSourceId;
          const isSelectedDs = !selectedKey && selectedDsId === ds.id;
          const dsKey = `ds:${ds.id}`;
          const dsOpen = isActive && expanded.has(dsKey);

          return (
            <div key={ds.id}>
              <div
                className={`tree-row tree-row-ds${isSelectedDs ? ' selected-node' : ''}${isActive ? ' active-ds' : ' inactive-ds'}`}
                tabIndex={0}
                onClick={(e) => {
                  setSelectedDsId(ds.id);
                  if (isActive && isToggleClick(e)) toggleFolder(dsKey);
                }}
                onDoubleClick={() => {
                  if (!isActive) onActivateDataSource(ds);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelectedDsId(ds.id);
                  const pos = clampMenu(e.clientX, e.clientY, 236, 285);
                  setCtxMenu({ kind: 'ds', x: pos.x, y: pos.y, ds });
                }}
                title={keyHint(`${ds.name} (${buildRedisUrl(ds)}) — Right-click for Properties, Ctrl+C/V to duplicate`)}
              >
                <button
                  type="button"
                  className="chevron-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isActive) onActivateDataSource(ds);
                    else toggleFolder(dsKey);
                  }}
                >
                  {dsOpen ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                </button>
                <span className="tree-icon">
                  <RedisLogoIcon size={14} />
                </span>
                {ds.color !== 'none' && <span className={`ds-color-dot c-${ds.color}`} />}
                <span className="tree-label">{ds.name}</span>
                {isActive && <span className="tree-pill-muted">db{db}</span>}
                {!isActive && (
                  <button
                    type="button"
                    className="tree-hover-action tree-connect-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onActivateDataSource(ds);
                    }}
                  >
                    Connect
                  </button>
                )}
              </div>

              {dsOpen && (
                <div className="tree-children-indent">
                  {!error && loading && keys.length === 0 && (
                    <div className="explorer-message">
                      Scanning keys…{scanned > 0 && ` ${Math.min(scanned, dbSize)} of ${dbSize}`}
                    </div>
                  )}
                  {!error && !loading && filteredKeys.length === 0 && (
                    <div className="explorer-message">
                      {hasMore ? 'No match among the keys read so far.' : 'No keys match filter.'}
                    </div>
                  )}

                  {viewMode === 'tree'
                    ? renderNode(tree, 0)
                    : filteredKeys.map((item) => {
                        const active = selectedKey === item.key;
                        const ttlText = formatRedisTTL(item.ttl);
                        return (
                          <div
                            key={item.key}
                            className={`tree-row redis-key-row${active ? ' active' : ''}`}
                            onClick={() => onSelectKey(item.key)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const pos = clampMenu(e.clientX, e.clientY, 224, 168);
                              setCtxMenu({ kind: 'key', x: pos.x, y: pos.y, keyName: item.key });
                            }}
                            title={`${item.key} (${item.type})`}
                          >
                            <span className={`redis-type-badge redis-t-${item.type}`}>
                              {keyTypeShort(item.type)}
                            </span>
                            <span className="tree-label">{item.key}</span>
                            {ttlText && (
                              <span
                                className={`redis-ttl-pill${item.ttl > 0 && item.ttl <= 60 ? ' ttl-expiring' : ''}`}
                                title={item.ttl > 0 && item.ttl <= 60 ? 'Expiring within 60 seconds' : `TTL: ${item.ttl}s`}
                              >
                                {ttlText}
                              </span>
                            )}
                          </div>
                        );
                      })}

                  {(hasMore || (loading && scanned > 0)) && (
                    <div style={{ padding: '6px 8px' }}>
                      <button
                        type="button"
                        className="btn"
                        style={{ width: '100%' }}
                        onClick={loading ? onStopSearch : onLoadMore}
                      >
                        {loading ? 'Stop' : 'Load More Keys (SCAN)'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Data Source Context Menu */}
      {ctxMenu && ctxMenu.kind === 'ds' && (
        <div
          ref={ctxRef}
          className="context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
        >
          <div className="context-menu-header">{ctxMenu.ds.name}</div>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onOpenProperties(ctxMenu.ds.id);
              setCtxMenu(null);
            }}
          >
            <SettingsGearIcon size={12} />
            <span>Properties…</span>
            <span className="ctx-shortcut">Shift+Enter</span>
          </button>
          {ctxMenu.ds.id !== activeDataSourceId && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onActivateDataSource(ctxMenu.ds);
                setCtxMenu(null);
              }}
            >
              <PlayIcon size={11} />
              <span>Connect / Switch Active</span>
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onAddDataSource();
              setCtxMenu(null);
            }}
          >
            <PlusIcon size={12} />
            <span>New Redis Data Source…</span>
          </button>
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              onOpenBulkDelete('', '*', false);
              setCtxMenu(null);
            }}
          >
            <TrashIcon size={12} />
            <span>Delete by Regex…</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onSearch();
              setCtxMenu(null);
            }}
          >
            <RefreshIcon size={12} />
            <span>Refresh</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const name = onDuplicateDataSource(ctxMenu.ds.id);
              if (name) flashToast(`Created '${name}'`);
              setCtxMenu(null);
            }}
          >
            <DuplicateIcon size={12} />
            <span>Duplicate</span>
            <span className="ctx-shortcut">{keyHint('Ctrl+D')}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const name = onCopyDataSource(ctxMenu.ds.id);
              if (name) flashToast(`Copied '${name}'`);
              setCtxMenu(null);
            }}
          >
            <CopyIcon size={12} />
            <span>Copy</span>
            <span className="ctx-shortcut">{keyHint('Ctrl+C')}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            disabled={!hasCopiedDataSource}
            onClick={() => {
              const name = onPasteDataSource();
              if (name) flashToast(`Created '${name}'`);
              setCtxMenu(null);
            }}
          >
            <DuplicateIcon size={12} />
            <span>Paste</span>
            <span className="ctx-shortcut">{keyHint('Ctrl+V')}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              void writeClipboard(buildRedisUrl(ctxMenu.ds)).catch(() => {});
              flashToast('Copied Redis URL');
              setCtxMenu(null);
            }}
          >
            <CopyIcon size={12} />
            <span>Copy Redis URL</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item danger"
            disabled={dataSources.length <= 1}
            onClick={() => {
              onRemoveDataSource(ctxMenu.ds.id);
              setCtxMenu(null);
            }}
          >
            <TrashIcon size={12} />
            <span>Remove</span>
            <span className="ctx-shortcut">Delete</span>
          </button>
        </div>
      )}

      {/* Namespace Folder Context Menu */}
      {ctxMenu && ctxMenu.kind === 'folder' && (
        <div
          ref={ctxRef}
          className="context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
        >
          <div className="context-menu-header">
            {ctxMenu.folderPath}:* ({ctxMenu.count})
          </div>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const glob = `${ctxMenu.folderPath}:*`;
              onPatternChange(glob);
              onSearch(glob);
              setCtxMenu(null);
            }}
          >
            <SearchIcon size={12} />
            <span>Filter to {ctxMenu.folderPath}:*</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              void writeClipboard(ctxMenu.folderPath).catch(() => {});
              flashToast('Copied namespace');
              setCtxMenu(null);
            }}
          >
            <CopyIcon size={12} />
            <span>Copy Namespace</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              onOpenBulkDelete(`^${escapeRegex(ctxMenu.folderPath)}:`, `${ctxMenu.folderPath}:*`, true);
              setCtxMenu(null);
            }}
          >
            <TrashIcon size={12} />
            <span>Delete by Regex…</span>
          </button>
        </div>
      )}

      {/* Key Context Menu */}
      {ctxMenu && ctxMenu.kind === 'key' && (
        <div
          ref={ctxRef}
          className="context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
        >
          <div className="context-menu-header">{ctxMenu.keyName}</div>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onSelectKey(ctxMenu.keyName);
              setCtxMenu(null);
            }}
          >
            <RefreshIcon size={12} />
            <span>Inspect Key</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              void writeClipboard(ctxMenu.keyName).catch(() => {});
              flashToast('Copied key name');
              setCtxMenu(null);
            }}
          >
            <CopyIcon size={12} />
            <span>Copy Key Name</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              void writeClipboard(`GET "${ctxMenu.keyName.replace(/"/g, '\\"')}"`)
                .catch(() => {});
              flashToast('Copied GET command');
              setCtxMenu(null);
            }}
          >
            <CopyIcon size={12} />
            <span>Copy CLI GET Command</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item danger"
            onClick={() => {
              onDeleteKey(ctxMenu.keyName);
              setCtxMenu(null);
            }}
          >
            <TrashIcon size={12} />
            <span>Delete Key</span>
            <span className="ctx-shortcut">Delete</span>
          </button>
        </div>
      )}
    </aside>
  );
}
