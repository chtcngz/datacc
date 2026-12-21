import { useEffect, useMemo, useRef, useState } from 'react';
import type { RedisKeySummary, RedisKeyType } from '../types';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  PlusIcon,
  RefreshIcon,
  SchemaIcon,
  SearchIcon,
  TrashIcon,
} from './Icons';

interface RedisKeyExplorerProps {
  db: number;
  databases: number;
  dbSize: number;
  keys: RedisKeySummary[];
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  pattern: string;
  selectedKey: string | null;
  onPatternChange: (pattern: string) => void;
  onSearch: () => void;
  onLoadMore: () => void;
  onSelectDB: (db: number) => void;
  onSelectKey: (key: string) => void;
  onDeleteKey: (key: string) => void;
  onOpenNewKey: () => void;
  onOpenInfo?: () => void;
}

interface TreeNode {
  path: string;
  label: string;
  children: Map<string, TreeNode>;
  leaf?: RedisKeySummary;
  count: number;
}

function keyTypeShort(t: RedisKeyType): string {
  switch (t) {
    case 'string':
      return 'STR';
    case 'hash':
      return 'HASH';
    case 'list':
      return 'LIST';
    case 'set':
      return 'SET';
    case 'zset':
      return 'ZSET';
    case 'stream':
      return 'STRM';
    default:
      return t.toUpperCase().slice(0, 4);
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
          label: isLast ? seg : seg,
          children: new Map(),
          count: 0,
        };
        cur.children.set(nodeKey, next);
      }
      next.count += 1;
      if (isLast) {
        next.leaf = item;
      }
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
  error,
  pattern,
  selectedKey,
  onPatternChange,
  onSearch,
  onLoadMore,
  onSelectDB,
  onSelectKey,
  onDeleteKey,
  onOpenNewKey,
  onOpenInfo,
}: RedisKeyExplorerProps) {
  const [viewMode, setViewMode] = useState<'tree' | 'flat'>('tree');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; keyName: string } | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);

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

  const tree = useMemo(() => buildKeyTree(keys), [keys]);

  // Auto-expand top-level namespaces when first keys arrive.
  useEffect(() => {
    if (expanded.size > 0 || keys.length === 0) return;
    const next = new Set<string>();
    for (const [k, node] of tree.children.entries()) {
      if (k.startsWith('dir:')) {
        next.add(node.path);
      }
    }
    if (next.size > 0 && next.size <= 12) {
      setExpanded(next);
    }
  }, [keys.length, tree, expanded.size]);

  const toggleFolder = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleContextMenu = (e: React.MouseEvent, keyName: string) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(Math.max(8, e.clientX), window.innerWidth - 220);
    const y = Math.min(Math.max(8, e.clientY), window.innerHeight - 130);
    setCtxMenu({ x, y, keyName });
  };

  const renderNode = (node: TreeNode, depth: number) => {
    const entries = Array.from(node.children.entries()).sort(([, a], [, b]) => {
      const aDir = a.leaf ? 1 : 0;
      const bDir = b.leaf ? 1 : 0;
      if (aDir !== bDir) return aDir - bDir;
      return a.label.localeCompare(b.label);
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
            style={{ paddingLeft: 6 }}
            onClick={() => onSelectKey(item.key)}
            onContextMenu={(e) => handleContextMenu(e, item.key)}
            title={`${item.key} (${item.type}${item.ttl >= 0 ? `, TTL ${item.ttl}s` : ', persistent'})`}
          >
            <span className={`redis-type-badge redis-t-${item.type}`}>
              {keyTypeShort(item.type)}
            </span>
            <span className="tree-label">{child.label}</span>
            {ttlText && <span className="redis-ttl-pill">{ttlText}</span>}
          </div>
        );
      }

      const isOpen = expanded.has(child.path);
      return (
        <div key={nodeKey}>
          <div
            className="tree-row tree-row-schema"
            onClick={() => toggleFolder(child.path)}
            title={`${child.path}:* (${child.count} keys)`}
          >
            <button
              type="button"
              className="chevron-btn"
              onClick={(e) => {
                e.stopPropagation();
                toggleFolder(child.path);
              }}
            >
              {isOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
            </button>
            <span className="tree-icon schema">
              <SchemaIcon size={13} />
            </span>
            <span className="tree-label">{child.label}</span>
            <span className="tree-meta">{child.count}</span>
          </div>
          {isOpen && (
            <div className={depth === 0 ? 'tree-children-db' : 'tree-children-schema'}>
              {renderNode(child, depth + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  const dbOptions = Array.from({ length: Math.max(16, databases) }, (_, i) => i);

  return (
    <aside className="explorer" aria-label="Redis Key Explorer">
      <div className="explorer-header">
        <span>Redis Keys</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          <select
            className="limit-select"
            style={{ height: 21, padding: '0 4px', fontSize: 10.5 }}
            value={db}
            onChange={(e) => onSelectDB(Number(e.target.value))}
            title="Select Redis database index"
            aria-label="Redis database"
          >
            {dbOptions.map((idx) => (
              <option key={idx} value={idx}>
                db{idx}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            style={{ width: 22, height: 22 }}
            onClick={onOpenNewKey}
            title="Create new Redis key"
            aria-label="New Key"
          >
            <PlusIcon size={12} />
          </button>
          {onOpenInfo && (
            <button
              type="button"
              className="btn btn-ghost"
              style={{ height: 22, padding: '0 5px', fontSize: 10.5 }}
              onClick={onOpenInfo}
              title="View live Redis server INFO"
            >
              Info
            </button>
          )}
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            style={{ width: 22, height: 22 }}
            onClick={onSearch}
            title="Refresh keys (SCAN)"
            disabled={loading}
          >
            <RefreshIcon size={12} />
          </button>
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
              type="text"
              className="input"
              placeholder="Pattern (e.g. user:*)"
              value={pattern}
              onChange={(e) => onPatternChange(e.target.value)}
            />
          </div>
          <button type="submit" className="btn" style={{ height: 25, padding: '0 7px' }} disabled={loading}>
            Scan
          </button>
        </form>

        <div className="redis-explorer-meta">
          <span className="status-mono">
            {keys.length} shown · {dbSize} total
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

      <div className="explorer-tree">
        {error && <div className="explorer-error">{error}</div>}
        {!error && loading && keys.length === 0 && (
          <div className="explorer-message">Scanning keys…</div>
        )}
        {!error && !loading && keys.length === 0 && (
          <div className="explorer-message">No keys match pattern.</div>
        )}

        {viewMode === 'tree'
          ? renderNode(tree, 0)
          : keys.map((item) => {
              const active = selectedKey === item.key;
              const ttlText = formatRedisTTL(item.ttl);
              return (
                <div
                  key={item.key}
                  className={`tree-row redis-key-row${active ? ' active' : ''}`}
                  onClick={() => onSelectKey(item.key)}
                  onContextMenu={(e) => handleContextMenu(e, item.key)}
                  title={`${item.key} (${item.type})`}
                >
                  <span className={`redis-type-badge redis-t-${item.type}`}>
                    {keyTypeShort(item.type)}
                  </span>
                  <span className="tree-label">{item.key}</span>
                  {ttlText && <span className="redis-ttl-pill">{ttlText}</span>}
                </div>
              );
            })}

        {hasMore && (
          <div style={{ padding: '6px 8px' }}>
            <button
              type="button"
              className="btn"
              style={{ width: '100%' }}
              onClick={onLoadMore}
              disabled={loading}
            >
              {loading ? 'Loading…' : 'Load More Keys (SCAN)'}
            </button>
          </div>
        )}
      </div>

      {ctxMenu && (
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
              void navigator.clipboard?.writeText(ctxMenu.keyName).catch(() => {});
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
              onSelectKey(ctxMenu.keyName);
              setCtxMenu(null);
            }}
          >
            <RefreshIcon size={12} />
            <span>Inspect Key</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onDeleteKey(ctxMenu.keyName);
              setCtxMenu(null);
            }}
          >
            <TrashIcon size={12} />
            <span>Delete Key</span>
          </button>
        </div>
      )}
    </aside>
  );
}
