import { useState } from 'react';
import { draftTitle, type HttpDraft } from '../httpRequest';
import { folderSize, folderTree, type HttpCollection, type HttpFolder } from '../httpStore';
import { ContextMenu, type MenuItem, type MenuState } from './ContextMenu';
import { ChevronRightIcon, MoreVerticalIcon } from './Icons';

export interface HttpTreeActions {
  open: (d: HttpDraft) => void;
  collection: (c: HttpCollection) => (MenuItem | null)[];
  folder: (c: HttpCollection, f: HttpFolder) => (MenuItem | null)[];
  request: (c: HttpCollection, d: HttpDraft) => (MenuItem | null)[];
}

export const HttpVerb = ({ method }: { method: string }) => (
  <span className={`http-verb m-${method.toLowerCase()}`} title={method}>
    {method === 'DELETE' ? 'DEL' : method === 'OPTIONS' ? 'OPT' : method}
  </span>
);

/** Collections with their folders and requests. `searching` opens all of them. */
export function HttpCollections({ collections, active, searching, actions }: { collections: HttpCollection[]; active: string; searching: boolean; actions: HttpTreeActions }) {
  // By collection and path: what was closed by hand stays so while requests come and go.
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const toggle = (id: string) =>
    setClosed((had) => {
      const next = new Set(had);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const row = (id: string, name: string, depth: number, what: string, items: () => (MenuItem | null)[], size?: number) => {
    const open = searching || !closed.has(id);
    const at = (x: number, y: number) => setMenu({ x, y, title: name, items: items() });
    return (
      <div
        className={`http-item http-group${depth ? '' : ' top'}`}
        style={{ paddingLeft: depth * 16 }}
        onContextMenu={(e) => {
          e.preventDefault();
          at(e.clientX, e.clientY);
        }}
      >
        <button type="button" className="http-item-open" aria-expanded={open} title={name} onClick={() => toggle(id)}>
          <ChevronRightIcon size={11} className={open ? 'open' : ''} />
          {depth > 0 && (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 4h4l1.5 1.7H14V12.5H2z" />
            </svg>
          )}
          <span className="http-item-name">{name}</span>
          {size !== undefined && <span className="http-count">{size}</span>}
        </button>
        <More label={`${what} ${name}`} onOpen={at} />
      </div>
    );
  };
  const folder = (c: HttpCollection, f: HttpFolder, depth: number): JSX.Element => (
    <div key={f.path}>
      {row(`${c.id}/${f.path}`, f.name, depth, 'Folder', () => actions.folder(c, f), folderSize(f))}
      {(searching || !closed.has(`${c.id}/${f.path}`)) && inside(c, f, depth + 1)}
    </div>
  );
  const inside = (c: HttpCollection, f: HttpFolder, depth: number) => (
    <>
      {f.folders.map((x) => folder(c, x, depth))}
      {f.requests.map((r) => {
        const at = (x: number, y: number) => setMenu({ x, y, title: draftTitle(r), items: actions.request(c, r) });
        return (
          <div
            key={r.id}
            className={`http-item${r.id === active ? ' active' : ''}`}
            style={{ paddingLeft: depth * 16 }}
            onContextMenu={(e) => {
              e.preventDefault();
              at(e.clientX, e.clientY);
            }}
          >
            <button type="button" className="http-item-open" title={r.url} onClick={() => actions.open(r)}>
              <HttpVerb method={r.method} />
              <span className="http-item-name">{draftTitle(r)}</span>
            </button>
            <More label={`Request ${draftTitle(r)}`} onOpen={at} />
          </div>
        );
      })}
    </>
  );
  return (
    <>
      {collections.map((c) => (
        <div key={c.id} id={`http-collection-${c.id}`}>
          {row(c.id, c.name, 0, 'Collection', () => actions.collection(c))}
          {(searching || !closed.has(c.id)) && (c.requests.length ? inside(c, folderTree(c.requests), 1) : <p className="http-none">No requests yet.</p>)}
        </div>
      ))}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </>
  );
}

const More = ({ label, onOpen }: { label: string; onOpen: (x: number, y: number) => void }) => (
  <button
    type="button"
    className="btn btn-icon btn-ghost"
    aria-haspopup="menu"
    aria-label={`${label}: more`}
    title="More"
    onClick={(e) => {
      const at = e.currentTarget.getBoundingClientRect();
      onOpen(at.left, at.bottom + 3);
    }}
  >
    <MoreVerticalIcon size={13} />
  </button>
);
