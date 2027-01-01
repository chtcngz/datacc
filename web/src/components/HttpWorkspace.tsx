import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { fetchHttpStore, saveHttpStore, sendHttp } from '../api';
import { hasHost, tellHost } from '../engineHost';
import { addressOf, buildRequest, draftTitle, fromCurl, newDraft, newId, pathRows, tidyDraft, type HttpDraft } from '../httpRequest';
import {
  addImport,
  addPast,
  closeDraft,
  deleteFolder,
  duplicateRequest,
  emptyStore,
  folderPath,
  folderTree,
  fromHost,
  environmentToPostman,
  isDirty,
  moveRequest,
  openDraft,
  readImport,
  readStore,
  renameFolder,
  savedCopy,
  saveDraft,
  toPostman,
  variablesOf,
  withoutFiles,
  withoutSecrets,
  type HttpCollection,
  type HttpFolder,
  type HttpStore,
} from '../httpStore';
import { openedText, openService, type HostService } from '../httpService';
import { triggerBlobDownload } from '../sqlPreview';
import { HttpAnswerView, type HttpOutcome } from './HttpAnswerView';
import { HttpCode } from './HttpCode';
import { HttpCollections, HttpVerb } from './HttpCollections';
import { HttpRequestBar } from './HttpRequestBar';
import { HttpRequestEditor, type HttpPart } from './HttpRequestEditor';
import { HttpRows } from './HttpRows';
import { CloseIcon, PlusIcon } from './Icons';

const download = (name: string, content: object) =>
  triggerBlobDownload(new Blob([`${JSON.stringify(content, null, 2)}\n`], { type: 'application/json' }), `${name.replace(/[\\/:*?"<>|]/g, '_')}.json`);

const host = window.parent === window ? null : window.parent;

type Dialog =
  | { kind: 'environments' }
  /** `move`: the request is saved already, and gets another name or place. */
  | { kind: 'save'; draft: HttpDraft; move: boolean; name: string; folder: string; collection: string; fresh: string }
  | { kind: 'name'; what: string; name: string; run: (name: string) => void }
  | { kind: 'close' | 'remove'; what: string; run: () => void };

/** The API client: requests sent by datacc itself, with collections, environments and a history. */
export function HttpWorkspace({ hidden, showExplorer, service = null }: { hidden: boolean; showExplorer: boolean; service?: HostService | null }) {
  const [store, setStore] = useState<HttpStore>(emptyStore);
  const [ready, setReady] = useState(false);
  // The requests kept outside came, or will not: what is added before them would be lost.
  const [settled, setSettled] = useState(!host);
  const [list, setList] = useState<'collections' | 'history'>('collections');
  const [search, setSearch] = useState('');
  const [outcomes, setOutcomes] = useState<Record<string, HttpOutcome>>({});
  const [sending, setSending] = useState<Record<string, AbortController>>({});
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [code, setCode] = useState(false);
  const [parts, setParts] = useState<Record<string, HttpPart>>({});
  const draft = store.open.find((d) => d.id === store.active) ?? store.open[0];
  const storeRef = useRef(store);
  storeRef.current = store;
  // Nothing is written over the page's copy before it was read.
  const hostRead = useRef(false);
  // The store as the page gave it: not sent back to it.
  const given = useRef<HttpStore | null>(null);

  // What datacc still has comes first; Rıhtım, which shows it in a frame, keeps a copy without secrets.
  useEffect(() => {
    let left = false;
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; store?: unknown } | null;
      if (event.source !== host || msg?.type !== 'http-store') return;
      hostRead.current = true;
      setSettled(true);
      const kept = readStore(msg.store);
      if (!kept) return;
      given.current = fromHost(storeRef.current, kept);
      setStore(given.current);
    };
    // Also later: the same requests may be open in another datacc of that page.
    if (host) window.addEventListener('message', onMessage);
    void fetchHttpStore()
      .catch(() => null)
      .then((saved) => {
        if (left) return;
        const own = readStore(saved);
        if (own) {
          hostRead.current = true;
          setSettled(true);
          setStore(own);
        } else if (host) {
          host.postMessage({ type: 'http-load' }, '*');
          window.setTimeout(() => setSettled(true), 3000);
        }
        setReady(true);
      });
    return () => {
      left = true;
      window.removeEventListener('message', onMessage);
    };
  }, []);

  const taken = useRef('');
  const [shownCollection, setShownCollection] = useState('');
  useEffect(() => {
    if (!ready || !settled || !service || taken.current === service.id) return;
    taken.current = service.id;
    const opened = openService(storeRef.current, service);
    if (!opened) {
      tellHost({ type: 'http-opened', id: service.id, error: 'document' });
      return setNotice(`${service.name}: its OpenAPI document could not be read.`);
    }
    const { store: next, collection, ...counts } = opened;
    setStore(next);
    setList('collections');
    setSearch('');
    setShownCollection(collection);
    setNotice(openedText(opened, service.name));
    tellHost({ type: 'http-opened', id: service.id, ...counts });
  }, [ready, settled, service]);
  useEffect(() => {
    if (shownCollection) document.getElementById(`http-collection-${shownCollection}`)?.scrollIntoView({ block: 'start' });
  }, [shownCollection]);

  const activeTab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Not returned: it is a promise in newer browsers, which React would call.
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [draft.id]);

  const flush = useCallback(() => {
    const now = withoutFiles(storeRef.current);
    void saveHttpStore(now).catch(() => setNotice('The requests could not be kept in datacc. Export them before you reload the page.'));
    if (host && hostRead.current && storeRef.current !== given.current) host.postMessage({ type: 'http-save', store: { ...withoutSecrets(now), open: [], active: '' } }, '*');
  }, []);
  const first = useRef(true);
  useEffect(() => {
    if (!ready) return;
    if (first.current) {
      first.current = false;
      return;
    }
    const id = window.setTimeout(flush, 500);
    return () => window.clearTimeout(id);
  }, [store, ready, flush]);

  useEffect(() => {
    if (!ready) return;
    window.addEventListener('datacc-leaving', flush);
    return () => window.removeEventListener('datacc-leaving', flush);
  }, [ready, flush]);

  const change = (patch: Partial<HttpDraft>) =>
    setStore((s) => ({ ...s, open: s.open.map((d) => (d.id === s.active ? { ...d, ...patch } : d)) }));
  const show = (d: HttpDraft) => setStore((s) => openDraft(s, d));

  const send = async () => {
    const built = buildRequest(draft, variablesOf(store));
    const { id } = draft;
    const done = (outcome: HttpOutcome) => setOutcomes((o) => ({ ...o, [id]: outcome }));
    if (typeof built === 'string') return done({ error: built, missing: [] });
    const control = new AbortController();
    setSending((s) => ({ ...s, [id]: control }));
    try {
      const answer = await sendHttp(built.payload, control.signal);
      done({ answer, missing: built.missing });
      setStore((s) => addPast(s, draft, answer.status, answer.durationMs));
    } catch (e) {
      const error = control.signal.aborted ? 'Cancelled. The server may have received the request.' : e instanceof Error ? e.message : 'The request failed.';
      done({ error, missing: built.missing });
      setStore((s) => addPast(s, draft, 0, 0));
    } finally {
      setSending(({ [id]: _, ...rest }) => rest);
    }
  };

  const save = () => {
    const home = store.collections.find((c) => c.requests.some((r) => r.id === draft.id));
    if (home) setStore((s) => saveDraft(s, draft, home.id));
    else setDialog({ kind: 'save', draft, move: false, folder: draft.folder ?? '', name: draft.name || draftTitle(draft), collection: store.collections[0]?.id ?? '', fresh: store.collections.length ? '' : 'My requests' });
  };
  const paste = (text: string) => {
    const read = fromCurl(text);
    if (typeof read === 'string') return setNotice(read);
    setNotice(read.notes.join(' '));
    change({ textKind: undefined, variables: undefined, ...tidyDraft(read.draft), id: draft.id, name: draft.name });
    if (read.draft.bodyType !== 'none') setPart('body');
  };
  const part = parts[draft.id] ?? (draft.bodyType === 'none' || pathRows(draft).some((r) => !r.value) ? 'params' : 'body');
  const setPart = (next: HttpPart) => setParts((p) => ({ ...p, [draft.id]: next }));
  const importFiles = async (files: FileList) => {
    const notes: string[] = [];
    for (const file of files) {
      const found = file.size > 8 << 20 ? 'This file is too large.' : readImport(await file.text());
      if (typeof found === 'string') notes.push(`${file.name}: ${found}`);
      else {
        setStore((s) => addImport(s, found));
        const count = found.collections.reduce((n, c) => n + c.requests.length, 0);
        notes.push(`${file.name}: ${count} requests, ${found.environments.length} environments.`, ...found.notes);
      }
    }
    setNotice(notes.join(' '));
  };
  const close = (d: HttpDraft) => {
    const run = () => {
      sending[d.id]?.abort();
      setStore((s) => closeDraft(s, d.id));
      setOutcomes(({ [d.id]: _, ...rest }) => rest);
    };
    if (isDirty(store, d) && (savedCopy(store, d.id) || !store.history.some((h) => h.draft.url === d.url))) {
      setDialog({ kind: 'close', what: `Close “${draftTitle(d)}” without saving its changes?`, run });
    } else run();
  };

  const wanted = search.trim().toLowerCase();
  const hit = (d: HttpDraft) => !wanted || `${d.folder ?? ''} ${d.name} ${d.method} ${addressOf(d)}`.toLowerCase().includes(wanted);
  const collections = useMemo(
    () => store.collections.map((c) => ({ ...c, requests: c.name.toLowerCase().includes(wanted) ? c.requests : c.requests.filter(hit) })).filter((c) => !wanted || c.requests.length),
    [store.collections, wanted],
  );
  const environment = store.environments.find((e) => e.id === store.environment);
  const vars = useMemo(() => variablesOf(store), [store.environments, store.environment]);
  const home = store.collections.find((c) => c.requests.some((r) => r.id === draft.id));

  const count = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;
  const inCollection = (id: string, folder = '') => {
    const d = newDraft({ name: 'New request', ...(folder ? { folder } : {}) });
    setStore((s) => openDraft(saveDraft(s, d, id), d));
  };
  const actions = {
    open: show,
    collection: (c: HttpCollection) => {
      const all = store.collections.find((x) => x.id === c.id) ?? c;
      return [
        { label: 'New request', run: () => inCollection(c.id) },
        {
          label: 'Rename…',
          run: () => setDialog({ kind: 'name', what: 'Rename the collection', name: c.name, run: (name) => setStore((s) => ({ ...s, collections: s.collections.map((x) => (x.id === c.id ? { ...x, name } : x)) })) }),
        },
        ...(all.source && hasHost ? [{ label: 'Update from the service', run: () => tellHost({ type: 'http-refresh', source: all.source }) }] : []),
        { label: 'Export for Postman', run: () => download(c.name, toPostman(all)) },
        null,
        {
          label: 'Delete…',
          danger: true,
          run: () => setDialog({ kind: 'remove', what: `Delete the collection “${c.name}” with ${count(all.requests.length)}?`, run: () => setStore((s) => ({ ...s, collections: s.collections.filter((x) => x.id !== c.id) })) }),
        },
      ];
    },
    folder: (c: HttpCollection, f: HttpFolder) => {
      const size = store.collections.find((x) => x.id === c.id)?.requests.filter((d) => d.folder === f.path || d.folder?.startsWith(`${f.path} / `)).length ?? 0;
      return [
        { label: 'New request', run: () => inCollection(c.id, f.path) },
        {
          label: 'Rename…',
          run: () =>
            setDialog({
              kind: 'name',
              what: 'Rename the folder',
              name: f.name,
              run: (name) => setStore((s) => renameFolder(s, c.id, f.path, [f.path.split(' / ').slice(0, -1).join(' / '), folderPath(name)].filter(Boolean).join(' / '))),
            }),
        },
        null,
        { label: 'Delete…', danger: true, run: () => setDialog({ kind: 'remove', what: `Delete the folder “${f.name}” with ${count(size)}?`, run: () => setStore((s) => deleteFolder(s, c.id, f.path)) }) },
      ];
    },
    request: (c: HttpCollection, r: HttpDraft) => [
      { label: 'Rename or move…', run: () => setDialog({ kind: 'save', draft: r, move: true, name: r.name || draftTitle(r), folder: r.folder ?? '', collection: c.id, fresh: '' }) },
      { label: 'Duplicate', run: () => setStore((s) => duplicateRequest(s, r.id)) },
      null,
      {
        label: 'Delete…',
        danger: true,
        run: () =>
          setDialog({
            kind: 'remove',
            what: `Delete “${draftTitle(r)}” from ${c.name}?`,
            run: () => setStore((s) => ({ ...s, collections: s.collections.map((x) => ({ ...x, requests: x.requests.filter((q) => q.id !== r.id) })) })),
          }),
      },
    ],
  };

  return (
    <div className="http-workspace" hidden={hidden}>
      <PanelGroup direction="horizontal">
        {showExplorer && (
          <>
            <Panel id="http-list" order={1} defaultSize={24} minSize={16} maxSize={45}>
              <div className="island-panel http-list">
                <div className="http-line">
                  <button type="button" className={`tab-item${list === 'collections' ? ' active' : ''}`} onClick={() => setList('collections')}>
                    Collections
                  </button>
                  <button type="button" className={`tab-item${list === 'history' ? ' active' : ''}`} onClick={() => setList('history')}>
                    History
                  </button>
                  <span className="http-gap" />
                  <label className="btn redis-tls-file" title="Collections and environments of Postman, an OpenAPI (Swagger) document as JSON, or what datacc exported">
                    Import
                    <input
                      type="file"
                      accept=".json"
                      multiple
                      aria-label="Import a file"
                      onChange={(e) => {
                        const files = e.target.files;
                        if (files?.length) void importFiles(files).then(() => (e.target.value = ''));
                      }}
                    />
                  </label>
                </div>
                <div className="http-line">
                  <button
                    type="button"
                    className="btn btn-icon http-new"
                    title="New collection"
                    aria-label="New collection"
                    onClick={() => setDialog({ kind: 'name', what: 'New collection', name: '', run: (name) => setStore((s) => ({ ...s, collections: [...s.collections, { id: newId(), name, requests: [] }] })) })}
                  >
                    <PlusIcon size={12} />
                  </button>
                  <input className="input" type="search" placeholder="Search requests" aria-label="Search requests" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <div className="http-items">
                  {list === 'collections' ? (
                    collections.length ? (
                      <HttpCollections collections={collections} active={draft.id} searching={Boolean(wanted)} actions={actions} />
                    ) : (
                      <p className="http-empty">{wanted ? 'Nothing found.' : 'Save a request, or import a Postman collection or an OpenAPI document.'}</p>
                    )
                  ) : store.history.length ? (
                    <>
                      {store.history
                        .filter((h) => hit(h.draft))
                        .map((h) => (
                          <div key={h.id} className="http-item">
                            <button
                              type="button"
                              className="http-item-open"
                              title={`${addressOf(h.draft)}\n${new Date(h.at).toLocaleString()}${h.status ? `, ${h.ms} ms` : ''}`}
                              onClick={() => show({ ...h.draft, id: newId() })}
                            >
                              <HttpVerb method={h.draft.method} />
                              <span className="http-item-name">{draftTitle(h.draft)}</span>
                              <span className={`http-status s${Math.floor(h.status / 100)}`}>{h.status || 'failed'}</span>
                            </button>
                          </div>
                        ))}
                      <button type="button" className="btn btn-ghost" onClick={() => setStore((s) => ({ ...s, history: [] }))}>
                        Clear history
                      </button>
                    </>
                  ) : (
                    <p className="http-empty">Requests you send are listed here.</p>
                  )}
                </div>
              </div>
            </Panel>
            <PanelResizeHandle className="resize-handle-h" />
          </>
        )}
        <Panel id="http-main" order={2} minSize={40}>
          <div className="island-panel http-main">
            <div className="http-tabs">
              <div className="tab-bar">
                {store.open.map((d) => (
                  <div
                    key={d.id}
                    ref={d.id === draft.id ? activeTab : undefined}
                    className={`tab-item${d.id === draft.id ? ' active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setStore((s) => ({ ...s, active: d.id }))}
                    onKeyDown={(e) => e.key === 'Enter' && setStore((s) => ({ ...s, active: d.id }))}
                    onAuxClick={(e) => e.button === 1 && close(d)}
                  >
                    <HttpVerb method={d.method} />
                    <span className="http-tab-name">{draftTitle(d)}</span>
                    {isDirty(store, d) && <span className="tab-dirty-dot" title="Not saved" />}
                    <button
                      type="button"
                      className="tab-close"
                      aria-label={`Close ${draftTitle(d)}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        close(d);
                      }}
                    >
                      <CloseIcon size={9} />
                    </button>
                  </div>
                ))}
              </div>
              <button type="button" className="tab-add" title="New request" aria-label="New request" onClick={() => show(newDraft())}>
                <PlusIcon size={11} />
              </button>
              <span className="http-gap" />
              <select className="input http-environment" aria-label="Environment" value={environment?.id ?? ''} onChange={(e) => setStore((s) => ({ ...s, environment: e.target.value }))}>
                <option value="">No environment</option>
                {store.environments.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
              <button type="button" className="btn" onClick={() => setDialog({ kind: 'environments' })}>
                Variables
              </button>
            </div>
            {notice && (
              <div className="http-note" role="status">
                {notice}{' '}
                <button type="button" className="btn btn-icon btn-ghost" aria-label="Dismiss" onClick={() => setNotice('')}>
                  <CloseIcon size={9} />
                </button>
              </div>
            )}
            <div
              className="http-body-row"
              onKeyDown={(e) => {
                if (!(e.ctrlKey || e.metaKey)) return;
                if (e.key === 'Enter' && !sending[draft.id]) {
                  e.preventDefault();
                  void send();
                }
                if (e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  save();
                }
              }}
            >
              <div className="http-column">
                <HttpRequestBar
                  key={draft.id}
                  draft={draft}
                  collection={home?.name}
                  vars={vars}
                  sending={Boolean(sending[draft.id])}
                  code={code}
                  beside={Boolean(store.beside)}
                  onChange={change}
                  onSend={() => void send()}
                  onCancel={() => sending[draft.id]?.abort()}
                  onSave={save}
                  onCode={() => setCode((c) => !c)}
                  onBeside={() => setStore(({ beside, ...s }) => (beside ? s : { ...s, beside: true }))}
                  onCurl={paste}
                />
                <PanelGroup key={store.beside ? 'beside' : 'under'} direction={store.beside ? 'horizontal' : 'vertical'} className={`http-split${store.beside ? ' beside' : ''}`}>
                  <Panel defaultSize={store.beside ? 50 : 42} minSize={15}>
                    <HttpRequestEditor key={draft.id} draft={draft} part={part} onPart={setPart} onChange={change} />
                  </Panel>
                  <PanelResizeHandle className={store.beside ? 'resize-handle-h' : 'resize-handle-v'} />
                  <Panel defaultSize={store.beside ? 50 : 58} minSize={15}>
                    <HttpAnswerView key={draft.id} outcome={outcomes[draft.id]} sending={Boolean(sending[draft.id])} />
                  </Panel>
                </PanelGroup>
              </div>
              {code && <HttpCode draft={draft} vars={environment?.vars ?? []} language={store.code ?? ''} onLanguage={(id) => setStore((s) => ({ ...s, code: id }))} onClose={() => setCode(false)} />}
            </div>
          </div>
        </Panel>
      </PanelGroup>
      {dialog && <HttpDialog dialog={dialog} store={store} setStore={setStore} onChange={setDialog} />}
    </div>
  );
}

interface HttpDialogProps {
  dialog: Dialog;
  store: HttpStore;
  setStore: React.Dispatch<React.SetStateAction<HttpStore>>;
  onChange: (next: Dialog | null) => void;
}

function HttpDialog({ dialog, store, setStore, onChange }: HttpDialogProps) {
  const close = () => onChange(null);
  const [shown, setShown] = useState(store.environment || store.environments[0]?.id || '');
  const env = store.environments.find((e) => e.id === shown);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onChange(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onChange]);
  const setEnv = (patch: Partial<HttpStore['environments'][number]>) =>
    setStore((s) => ({ ...s, environments: s.environments.map((e) => (e.id === shown ? { ...e, ...patch } : e)) }));

  if (dialog.kind === 'environments') {
    return (
      <div className="modal-backdrop">
        <div className="modal-card http-dialog" role="dialog" aria-modal="true" aria-label="Variables">
          <div className="modal-header">
            <span>Variables</span>
          </div>
          <div className="structure-body">
            <p className="form-hint-plain">
              Write <code>{'{{name}}'}</code> anywhere in a request. The chosen environment gives the value. <code>{'{{$guid}}'}</code> and <code>{'{{$timestamp}}'}</code> are always there.
            </p>
            <div className="http-line">
              <select className="input" aria-label="Environment to edit" value={shown} onChange={(e) => setShown(e.target.value)}>
                {!store.environments.length && <option value="">None yet</option>}
                {store.environments.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const id = newId();
                  setStore((s) => ({ ...s, environments: [...s.environments, { id, name: `Environment ${s.environments.length + 1}`, vars: [] }], environment: s.environment || id }));
                  setShown(id);
                }}
              >
                New
              </button>
              {env && (
                <>
                  <button type="button" className="btn" title="Save as a Postman file, without secret values" onClick={() => download(env.name, environmentToPostman(env))}>
                    Export
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() =>
                      onChange({
                        kind: 'remove',
                        what: `Delete the environment “${env.name}” with its variables?`,
                        run: () => setStore((s) => ({ ...s, environments: s.environments.filter((e) => e.id !== env.id), environment: s.environment === env.id ? '' : s.environment })),
                      })
                    }
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
            {env && (
              <>
                <input className="input" aria-label="Name of the environment" value={env.name} onChange={(e) => setEnv({ name: e.target.value })} />
                <HttpRows label="Variables" rows={env.vars} secrets onChange={(vars) => setEnv({ vars })} />
              </>
            )}
          </div>
          <div className="modal-footer" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-primary" onClick={close}>
              Done
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (dialog.kind === 'name') {
    const name = dialog.name.trim();
    return (
      <div className="modal-backdrop">
        <form
          className="modal-card http-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={dialog.what}
          onSubmit={(e) => {
            e.preventDefault();
            if (!name) return;
            dialog.run(name);
            close();
          }}
        >
          <div className="modal-header">
            <span>{dialog.what}</span>
          </div>
          <div className="structure-body">
            <input className="input" autoFocus aria-label="Name" placeholder="Name" value={dialog.name} onChange={(e) => onChange({ ...dialog, name: e.target.value })} />
          </div>
          <div className="modal-footer">
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!name}>
              OK
            </button>
          </div>
        </form>
      </div>
    );
  }
  if (dialog.kind === 'save') {
    const title = dialog.move ? 'Rename or move' : 'Save request';
    const folders = new Set<string>();
    const walk = (f: HttpFolder) =>
      f.folders.forEach((x) => {
        folders.add(x.path);
        walk(x);
      });
    walk(folderTree(store.collections.find((c) => c.id === dialog.collection)?.requests ?? []));
    const ok = dialog.name.trim() && (dialog.collection || dialog.fresh.trim());
    return (
      <div className="modal-backdrop">
        <form
          className="modal-card http-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onSubmit={(e) => {
            e.preventDefault();
            if (!ok) return;
            const id = dialog.collection || newId();
            const { folder: _, ...bare } = dialog.draft;
            const folder = folderPath(dialog.folder);
            const d: HttpDraft = { ...bare, name: dialog.name.trim(), ...(folder ? { folder } : {}) };
            setStore((s) => {
              const with_ = dialog.collection ? s : { ...s, collections: [...s.collections, { id, name: dialog.fresh.trim(), requests: [] }] };
              return dialog.move ? moveRequest(with_, d.id, { name: d.name, folder, collection: id }) : saveDraft(with_, d, id);
            });
            close();
          }}
        >
          <div className="modal-header">
            <span>{title}</span>
          </div>
          <div className="structure-body form-grid">
            <div className="form-field">
              <label htmlFor="http-save-name">Name</label>
              <input id="http-save-name" className="input" autoFocus value={dialog.name} onChange={(e) => onChange({ ...dialog, name: e.target.value })} />
            </div>
            <div className="form-field">
              <label htmlFor="http-save-in">Collection</label>
              <select id="http-save-in" className="input" value={dialog.collection} onChange={(e) => onChange({ ...dialog, collection: e.target.value })}>
                {store.collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="">New collection…</option>
              </select>
            </div>
            {!dialog.collection && (
              <input className="input" aria-label="Name of the collection" placeholder="Name of the collection" value={dialog.fresh} onChange={(e) => onChange({ ...dialog, fresh: e.target.value })} />
            )}
            <div className="form-field">
              <label htmlFor="http-save-folder">Folder (none: at the top of the collection)</label>
              <input id="http-save-folder" className="input" autoComplete="off" placeholder="Orders, or Orders / Old" value={dialog.folder} onChange={(e) => onChange({ ...dialog, folder: e.target.value })} />
              {folders.size > 0 && (
                <div className="http-folders">
                  {[...folders].slice(0, 12).map((f) => (
                    <button key={f} type="button" className="btn" onClick={() => onChange({ ...dialog, folder: f })}>
                      {f}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={!ok}>
              Save
            </button>
          </div>
        </form>
      </div>
    );
  }
  return (
    <div className="modal-backdrop">
      <div className="modal-card http-dialog" role="alertdialog" aria-modal="true" aria-label={dialog.what}>
        <div className="structure-body">{dialog.what}</div>
        <div className="modal-footer">
          <button type="button" className="btn" autoFocus onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              dialog.run();
              close();
            }}
          >
            {dialog.kind === 'close' ? 'Close' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}
