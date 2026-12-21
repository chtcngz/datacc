import { useEffect, useMemo, useRef, useState } from 'react';
import { CloseIcon, SearchIcon } from './Icons';

export interface LocalFilterItem {
  key: string;
  label: string;
  isNull: boolean;
  isEmpty: boolean;
  count: number;
}

interface LocalFilterPopoverProps {
  colName: string;
  anchorRect: DOMRect;
  rows: unknown[][];
  colIndex: number;
  selectedKeys: Set<string>;
  onChange: (nextKeys: Set<string>) => void;
  onClose: () => void;
}

export function serializeFilterValue(val: unknown): {
  key: string;
  label: string;
  isNull: boolean;
  isEmpty: boolean;
} {
  if (val === null || val === undefined) {
    return { key: '__DG_NULL__', label: '<null>', isNull: true, isEmpty: false };
  }
  if (val === '') {
    return { key: '__DG_EMPTY__', label: '<empty>', isNull: false, isEmpty: true };
  }
  if (typeof val === 'object') {
    const s = JSON.stringify(val);
    return { key: `s:${s}`, label: s, isNull: false, isEmpty: false };
  }
  const s = String(val);
  return { key: `s:${s}`, label: s, isNull: false, isEmpty: false };
}

export function LocalFilterPopover({
  colName,
  anchorRect,
  rows,
  colIndex,
  selectedKeys,
  onChange,
  onClose,
}: LocalFilterPopoverProps) {
  const popRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    inputRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const items = useMemo<LocalFilterItem[]>(() => {
    const map = new Map<string, LocalFilterItem>();
    for (const row of rows) {
      const info = serializeFilterValue(row[colIndex]);
      const existing = map.get(info.key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(info.key, { ...info, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.isNull !== b.isNull) return a.isNull ? -1 : 1;
      if (a.isEmpty !== b.isEmpty) return a.isEmpty ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [rows, colIndex]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => it.label.toLowerCase().includes(q));
  }, [items, search]);

  const visibleSelectedCount = filteredItems.filter((it) => selectedKeys.has(it.key)).length;
  const allVisibleSelected =
    filteredItems.length > 0 && visibleSelectedCount === filteredItems.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  const popW = 310;
  const popH = 380;
  const left = Math.min(Math.max(8, anchorRect.left), window.innerWidth - popW - 8);
  const top = Math.min(Math.max(8, anchorRect.bottom + 4), window.innerHeight - popH - 8);

  const toggleAllVisible = () => {
    const next = new Set(selectedKeys);
    if (allVisibleSelected) {
      for (const it of filteredItems) next.delete(it.key);
    } else {
      for (const it of filteredItems) next.add(it.key);
    }
    onChange(next);
  };

  const toggleOne = (key: string) => {
    const next = new Set(selectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(next);
  };

  return (
    <div
      ref={popRef}
      className="local-filter-popover"
      style={{ left, top, width: popW }}
      role="dialog"
      aria-label={`Local Filter For '${colName}'`}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="lf-header">
        Local Filter For &apos;{colName}&apos;
      </div>

      <div className="lf-search-wrap">
        <div className="lf-search-box">
          <SearchIcon size={13} />
          <input
            ref={inputRef}
            type="text"
            className="lf-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter values…"
          />
          {search && (
            <button
              type="button"
              className="lf-search-clear"
              onClick={() => setSearch('')}
              aria-label="Clear search"
            >
              <CloseIcon size={11} />
            </button>
          )}
        </div>
      </div>

      <div className="lf-cols-hdr">
        <input
          type="checkbox"
          checked={allVisibleSelected}
          ref={(el) => {
            if (el) el.indeterminate = someVisibleSelected;
          }}
          onChange={toggleAllVisible}
          aria-label="Toggle all visible values"
        />
        <span className="lf-col-val">Value</span>
        <span className="lf-col-cnt">Count</span>
      </div>

      <div className="lf-list">
        {filteredItems.slice(0, 300).map((it) => {
          const checked = selectedKeys.has(it.key);
          return (
            <label key={it.key} className={`lf-row${checked ? ' checked' : ''}`}>
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggleOne(it.key)}
              />
              <span
                className={`lf-row-val${it.isNull || it.isEmpty ? ' muted-italic' : ''}`}
                title={it.label}
              >
                {it.label}
              </span>
              <span className="lf-row-cnt">{it.count}</span>
            </label>
          );
        })}
        {filteredItems.length === 0 && (
          <div className="lf-empty">No matching values</div>
        )}
        {filteredItems.length > 300 && (
          <div className="lf-empty">
            Showing first 300 of {filteredItems.length} values — refine search
          </div>
        )}
      </div>

      <div className="lf-footer">
        {selectedKeys.size === 0 ? (
          <span>Select a checkbox to filter rows</span>
        ) : (
          <>
            <span>{selectedKeys.size} selected</span>
            <button
              type="button"
              className="lf-clear-btn"
              onClick={() => onChange(new Set())}
            >
              Clear filter
            </button>
          </>
        )}
      </div>
    </div>
  );
}
