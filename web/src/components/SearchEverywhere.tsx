import { useEffect, useMemo, useRef, useState } from 'react';
import { rank } from '../searchRank';
import { useReturnFocus } from '../useReturnFocus';
import { SearchIcon } from './Icons';

export interface SearchItem {
  id: string;
  label: string;
  /** Where it is or what it is, shown dimmed. */
  detail: string;
  icon: JSX.Element;
  run: () => void;
  /** Offered only once this many characters are typed; columns are too many otherwise. */
  minChars?: number;
}

const LIMIT = 80;

export function SearchEverywhere({
  title,
  placeholder,
  items,
  onClose,
}: {
  title: string;
  placeholder: string;
  items: SearchItem[];
  onClose: () => void;
}) {
  useReturnFocus();
  const [needle, setNeedle] = useState('');
  const [at, setAt] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const typed = needle.trim().length;
  const found = useMemo(
    () => rank(items.filter((i) => typed >= (i.minChars ?? 0)), needle, (i) => i.label, LIMIT, (i) => (i.minChars ? 1 : 0)),
    [items, needle, typed],
  );
  const current = Math.min(at, found.length - 1);

  useEffect(() => {
    listRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const pick = (item: SearchItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div className="modal-backdrop search-everywhere-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card search-everywhere"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          else if (e.key === 'Enter') pick(found[current]);
          else if (e.key === 'ArrowDown') setAt(found.length ? (current + 1) % found.length : 0);
          else if (e.key === 'ArrowUp') setAt(found.length ? (current - 1 + found.length) % found.length : 0);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <div className="search-everywhere-input">
          <SearchIcon size={14} />
          <input
            autoFocus
            value={needle}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(e) => {
              setNeedle(e.target.value);
              setAt(0);
            }}
          />
        </div>
        <div className="search-everywhere-list" role="listbox" ref={listRef}>
          {found.map((item, i) => (
            <div
              key={item.id}
              role="option"
              aria-selected={i === current}
              className={`search-everywhere-item${i === current ? ' active' : ''}`}
              onMouseMove={() => setAt(i)}
              onClick={() => pick(item)}
            >
              {item.icon}
              <span className="search-everywhere-label">{item.label}</span>
              <span className="search-everywhere-detail">{item.detail}</span>
            </div>
          ))}
          {found.length === 0 && <div className="results-empty">Nothing found.</div>}
        </div>
        <div className="search-everywhere-footer">
          <span><kbd>↑↓</kbd> Navigate</span>
          <span><kbd>↵</kbd> Open</span>
          <span><kbd>Esc</kbd> Close</span>
          <span className="se-count">{found.length} results</span>
        </div>
      </div>
    </div>
  );
}
