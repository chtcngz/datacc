import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchKafkaTopics, fetchNatsStreams, findRedisKeys } from '../api';
import { KEY_MIN_CHARS, KeySearch, type KeySearchState } from '../keySearch';
import { NameListCache, type NameList } from '../nameLists';
import { natsKind, natsProblem } from '../natsNames';
import { sortKeys } from '../redisKeys';
import { groupNames, LIST_LIMIT, type Named, type SearchGroup, type SearchKind } from '../searchGroups';
import { useReturnFocus } from '../useReturnFocus';
import { EngineIcon } from './EngineIcon';
import { SearchIcon } from './Icons';

export interface SearchItem extends Named {
  /** Where it is or what it is, shown dimmed. */
  detail: string;
  icon: JSX.Element;
  run: () => void;
  action?: boolean;
}

/** The servers whose names are looked up while one types, each only where datacc is connected to it. */
export interface SearchServers {
  /** The screen in view: its names come first among equals. */
  current: SearchKind;
  postgres: boolean;
  redis?: { db: number };
  /** The connection in use: another one has other names. */
  kafka?: unknown;
  nats?: unknown;
  open: (engine: 'redis' | 'kafka' | 'nats', name: string) => void;
}

const TITLE: Record<SearchKind, string> = {
  postgres: 'PostgreSQL',
  redis: 'Redis keys',
  kafka: 'Kafka topics',
  nats: 'NATS streams',
  action: 'Actions',
};

const topicLists = new NameListCache(fetchKafkaTopics);
const streamLists = new NameListCache(fetchNatsStreams);
const count = (n: number) => n.toLocaleString('en-US');

function useNames<T>(cache: NameListCache<T>, connection: unknown, wanted: boolean): NameList<T> | null {
  const [list, setList] = useState<NameList<T> | null>(null);
  useEffect(() => {
    if (!wanted || connection === undefined) return;
    let gone = false;
    void cache.get(connection, (next) => {
      if (!gone) setList(next);
    });
    return () => {
      gone = true;
    };
  }, [cache, connection, wanted]);
  return list;
}

/** Asked a moment after the last key, so that a word typed in one go is one search. */
const TYPING_MS = 180;

function useKeySearch(needle: string, wanted: boolean): { state: KeySearchState | null; further: () => void } {
  const [state, setState] = useState<KeySearchState | null>(null);
  const ref = useRef<KeySearch | null>(null);
  useEffect(() => {
    const search = new KeySearch(findRedisKeys, setState);
    ref.current = search;
    return () => search.stop();
  }, []);
  useEffect(() => {
    if (!wanted) return;
    const timer = window.setTimeout(() => ref.current?.search(needle), TYPING_MS);
    return () => window.clearTimeout(timer);
  }, [needle, wanted]);
  return { state, further: () => ref.current?.further() };
}

type Row = { key: string; pick: () => void } & ({ item: SearchItem } | { more: number; kind: SearchKind });

export function SearchEverywhere({
  title,
  placeholder,
  items,
  servers,
  onClose,
}: {
  title: string;
  placeholder: string;
  items: SearchItem[];
  servers?: SearchServers;
  onClose: () => void;
}) {
  useReturnFocus();
  const [needle, setNeedle] = useState('');
  const [tab, setTab] = useState<SearchKind | 'all'>('all');
  /** The row chosen with the keys or the mouse. Until then it is the first one, whatever arrives. */
  const [chosen, setChosen] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const typed = needle.trim();

  const looked = (kind: SearchKind) => tab === kind || (tab === 'all' && typed.length > 0);
  const topics = useNames(topicLists, servers?.kafka, looked('kafka'));
  const streams = useNames(streamLists, servers?.nats, looked('nats'));
  const keys = useKeySearch(needle, servers?.redis !== undefined && looked('redis'));

  const open = servers?.open;
  const db = servers?.redis?.db;
  const topicItems = useMemo(
    () =>
      (topics?.names ?? []).map(
        (t): SearchItem => ({
          id: `topic:${t.name}`,
          label: t.name,
          detail: `${t.partitions} ${t.partitions === 1 ? 'partition' : 'partitions'}`,
          icon: <EngineIcon engine="kafka" size={13} />,
          last: t.name.startsWith('__'),
          run: () => open?.('kafka', t.name),
        }),
      ),
    [topics, open],
  );
  const streamItems = useMemo(
    () =>
      (streams?.names ?? []).map((name): SearchItem => {
        const { label, detail } = natsKind(name);
        return { id: `stream:${name}`, label, detail, icon: <EngineIcon engine="nats" size={13} />, run: () => open?.('nats', name) };
      }),
    [streams, open],
  );
  const keyItems = useMemo(
    () =>
      sortKeys(keys.state?.keys ?? []).map(
        (k): SearchItem => ({
          id: `key:${k.key}`,
          label: k.key,
          detail: `${k.type} in db${db}`,
          icon: <EngineIcon engine="redis" size={13} />,
          run: () => open?.('redis', k.key),
        }),
      ),
    [keys.state, open, db],
  );

  const kinds: SearchKind[] = [];
  if (servers?.postgres) kinds.push('postgres');
  if (servers?.redis) kinds.push('redis');
  if (servers?.kafka !== undefined) kinds.push('kafka');
  if (servers?.nats !== undefined) kinds.push('nats');
  /** With PostgreSQL alone, or nothing, there is one list, as in Recent Tabs. */
  const grouped = kinds.some((k) => k !== 'postgres');
  if (grouped) kinds.push('action');

  const groups = useMemo((): SearchGroup<SearchItem>[] => {
    if (!grouped) return groupNames({ postgres: items }, needle, 'postgres');
    const all: Partial<Record<SearchKind, SearchItem[]>> = {
      postgres: items.filter((i) => !i.action),
      redis: typed.length >= KEY_MIN_CHARS ? keyItems : [],
      kafka: topicItems,
      nats: streamItems,
      action: items.filter((i) => i.action),
    };
    // A * is only for Redis: the other lists are compared here.
    if (typed.includes('*') && tab !== 'redis') for (const k of ['postgres', 'kafka', 'nats', 'action'] as const) all[k] = [];
    if (tab !== 'all') return groupNames({ [tab]: all[tab] }, needle, tab);
    // With nothing typed the names of the servers are not asked for, nor shown.
    if (!typed) all.kafka = all.nats = [];
    return groupNames(all, needle, servers?.current ?? 'postgres');
  }, [grouped, items, keyItems, topicItems, streamItems, needle, typed, tab, servers?.current]);

  const showTab = (next: SearchKind | 'all') => {
    setTab(next);
    setChosen(null);
    inputRef.current?.focus();
  };

  const headed = grouped && tab === 'all';
  const rows: Row[] = groups.flatMap((g): Row[] => [
    ...g.items.map((item): Row => ({
      key: item.id,
      item,
      pick: () => {
        onClose();
        item.run();
      },
    })),
    ...(headed && g.total > g.items.length ? [{ key: `more:${g.kind}`, more: g.total - g.items.length, kind: g.kind, pick: () => showTab(g.kind) }] : []),
  ]);
  const current = Math.max(0, rows.findIndex((r) => r.key === chosen));
  const activeKey = rows[current]?.key;

  useEffect(() => {
    listRef.current?.querySelector('.active')?.scrollIntoView({ block: current === 0 ? 'end' : 'nearest' });
  }, [activeKey, current]);

  /** What there is to say of a server's names beside those found. */
  const noteOf = (kind: SearchKind): JSX.Element | null => {
    if (kind === 'redis' && servers?.redis && looked('redis')) {
      if (typed.length < KEY_MIN_CHARS) return tab === 'redis' ? <>Type at least {KEY_MIN_CHARS} characters. A * stands for anything.</> : null;
      const s = keys.state;
      if (!s || s.needle !== typed) return <>Searching…</>;
      if (s.searching) return <>Searching… {s.dbSize > 0 && `${count(s.scanned)} of ${count(s.dbSize)} keys looked at`}</>;
      const again = (text: string) => (
        <button type="button" className="se-link" onClick={() => { keys.further(); inputRef.current?.focus(); }}>{text}</button>
      );
      if (s.error) return <><span className="se-error" title={s.error}>{s.error}</span> {again('Try again')}</>;
      if (s.more) return <>{count(s.scanned)} of {count(s.dbSize)} keys looked at {again('Look further')}</>;
      // In its own list the line stays, so that the rows do not move when the search ends.
      if (tab === 'redis') return <>All {count(s.dbSize)} keys looked at</>;
    }
    const list = kind === 'kafka' ? topics : kind === 'nats' ? streams : null;
    if (list && looked(kind)) {
      if (list.error) {
        const text = kind === 'nats' ? natsProblem(list.error) : list.error;
        return <span className="se-error" title={text}>{text}</span>;
      }
      if (list.loading && !list.names.length) return <>Loading…</>;
    }
    return null;
  };

  /** A server that found nothing is named only where there is something to say. */
  const quiet = kinds.filter((k) => (tab === 'all' || tab === k) && !groups.some((g) => g.kind === k)).map((kind) => ({ kind, note: noteOf(kind) })).filter((x) => x.note);
  const total = groups.reduce((sum, g) => sum + g.total, 0);
  const tabs: (SearchKind | 'all')[] = ['all', ...kinds];

  const head = (kind: SearchKind, note: JSX.Element | null) =>
    (headed || note) && (
      <div className="se-head" key={`head:${kind}`} role="presentation">
        <span>{TITLE[kind]}</span>
        {note && <span className="se-note" role="status">{note}</span>}
      </div>
    );

  return (
    <div className="modal-backdrop search-everywhere-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card search-everywhere"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // A button that has the focus is pressed by its own key.
          const onButton = e.target instanceof HTMLButtonElement;
          const step = (by: number) => rows.length && setChosen(rows[(current + by + rows.length) % rows.length].key);
          if (e.key === 'Escape') onClose();
          else if (e.key === 'Enter' && !onButton) rows[current]?.pick();
          else if (e.key === 'ArrowDown') step(1);
          else if (e.key === 'ArrowUp') step(-1);
          else if (e.key === 'Tab' && grouped) showTab(tabs[(tabs.indexOf(tab) + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <div className="search-everywhere-input">
          <SearchIcon size={14} />
          <input
            ref={inputRef}
            autoFocus
            value={needle}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(e) => {
              setNeedle(e.target.value);
              setChosen(null);
            }}
          />
        </div>
        {grouped && (
          <div className="se-tabs" role="tablist" aria-label="Where to search">
            {tabs.map((t) => (
              <button key={t} type="button" role="tab" tabIndex={-1} aria-selected={t === tab} className={`se-tab${t === tab ? ' active' : ''}`} onClick={() => showTab(t)}>
                {t === 'all' ? 'All' : TITLE[t]}
              </button>
            ))}
          </div>
        )}
        <div className="search-everywhere-list" role="listbox" aria-label="Results" ref={listRef}>
          {groups.map((g) => (
            <div key={g.kind} role="group" aria-label={TITLE[g.kind]}>
              {head(g.kind, noteOf(g.kind))}
              {rows
                .filter((r) => ('item' in r ? g.items.includes(r.item) : r.kind === g.kind))
                .map((r) => (
                  <div
                    key={r.key}
                    role="option"
                    aria-selected={r.key === activeKey}
                    className={`search-everywhere-item${r.key === activeKey ? ' active' : ''}${'item' in r ? '' : ' se-more'}`}
                    onMouseMove={() => r.key !== activeKey && setChosen(r.key)}
                    onClick={r.pick}
                  >
                    {'item' in r ? (
                      <>
                        {r.item.icon}
                        <span className="search-everywhere-label" title={r.item.label}>{r.item.label}</span>
                        <span className="search-everywhere-detail">{r.item.detail}</span>
                      </>
                    ) : (
                      <span>{count(r.more)} more</span>
                    )}
                  </div>
                ))}
            </div>
          ))}
          {quiet.map(({ kind, note }) => head(kind, note))}
          {rows.length === 0 && quiet.length === 0 && <div className="results-empty">Nothing found.</div>}
        </div>
        <div className="search-everywhere-footer">
          <span><kbd>↑↓</kbd> Navigate</span>
          <span><kbd>↵</kbd> Open</span>
          {grouped && <span><kbd>Tab</kbd> Next list</span>}
          <span><kbd>Esc</kbd> Close</span>
          <span className="se-count">
            {`${!headed && total > LIST_LIMIT ? `${LIST_LIMIT} of ${count(total)}` : count(total)} ${total === 1 ? 'result' : 'results'}`}
          </span>
        </div>
      </div>
    </div>
  );
}
