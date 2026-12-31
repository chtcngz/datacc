import { useEffect, useMemo, useRef, useState } from 'react';
import { writeClipboard } from '../clipboard';
import { cookiesOf, findAll, findPath, hexText, jsonTable, type JsonTable } from '../httpAnswer';
import { jsonParts, prettyJson, sizeText, type HttpAnswer } from '../httpRequest';
import { triggerBlobDownload } from '../sqlPreview';
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, CopyIcon, DownloadIcon, FilterIcon, HttpIcon, SearchIcon } from './Icons';
import { JsonTree, isJsonText } from './JsonView';

/** How many bytes are shown in hex. */
const HEX = 64 << 10;
/** How much is shown before it is asked for: a page with megabytes of text is slow. */
const SHOWN = 200_000;

export interface HttpOutcome {
  answer?: HttpAnswer;
  error?: string;
  /** Variables without a value, sent as they were written. */
  missing: string[];
}

const CUT = {
  size: 'Only the first 10 MB are here.',
  time: 'The answer had not ended when the time was up. This is what came until then.',
  connection: 'The connection broke before the answer had ended.',
};

function bytesOf(answer: HttpAnswer): Uint8Array<ArrayBuffer> {
  return answer.data ? Uint8Array.from(atob(answer.data), (c) => c.charCodeAt(0)) : new TextEncoder().encode(answer.text);
}

const IMAGE = /^image\/(png|jpeg|gif|webp|avif|bmp|x-icon)$/;
// An answer is shown as the page it is, without its scripts and without fetching anything it names.
const page = (html: string) => `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">${html}`;

type Look = 'pretty' | 'raw' | 'preview' | 'hex' | 'base64';

interface HttpAnswerViewProps {
  outcome?: HttpOutcome;
  sending: boolean;
}

export function HttpAnswerView({ outcome, sending }: HttpAnswerViewProps) {
  if (sending) {
    return (
      <div className="http-empty">
        <span className="spinner" style={{ width: 18, height: 18 }} />
        <span>Waiting for the answer…</span>
      </div>
    );
  }
  if (!outcome) {
    return (
      <div className="http-empty">
        <div className="empty-state-card">
          <HttpIcon size={28} />
          <h3>The answer appears here</h3>
          <p>
            Write an address above and press Send. A whole <code>curl</code> command can be pasted there too, and{' '}
            <code>{'{{name}}'}</code> takes its value from the environment you choose.
          </p>
        </div>
      </div>
    );
  }
  const missing = outcome.missing.length > 0 && (
    <div className="http-note">No value in the chosen environment, sent as written: {outcome.missing.map((m) => `{{${m}}}`).join(', ')}</div>
  );
  if (!outcome.answer) {
    return (
      <div className="http-answer">
        {missing}
        <div className="form-error" role="alert">
          {outcome.error}
        </div>
      </div>
    );
  }
  return <Answer answer={outcome.answer} missing={missing} />;
}

function Answer({ answer, missing }: { answer: HttpAnswer; missing: React.ReactNode }) {
  const type = answer.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value.split(';')[0].trim().toLowerCase() ?? '';
  const image = Boolean(answer.data) && IMAGE.test(type);
  const pretty = useMemo(() => (answer.data ? null : prettyJson(answer.text)), [answer]);
  const tree = useMemo(() => !answer.data && isJsonText(answer.text), [answer]);
  const html = !answer.data && type === 'text/html';
  const kind = answer.data ? (image ? 'Image' : 'Binary') : pretty !== null ? 'JSON' : html ? 'HTML' : /[/+]xml$/.test(type) ? 'XML' : 'Text';
  const first: Look = image ? 'preview' : answer.data ? 'hex' : pretty !== null ? 'pretty' : 'raw';

  const [view, setView] = useState<'body' | 'cookies' | 'headers'>('body');
  const [picked, setLook] = useState<Look>(first);
  const [whole, setWhole] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [search, setSearch] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  // Another answer in the same tab keeps the look, where it has it.
  const looks: Look[] = [...(pretty !== null ? (['pretty'] as const) : []), ...(answer.data ? [] : (['raw'] as const)), ...(tree || html || image ? (['preview'] as const) : []), 'hex', 'base64'];
  const look = looks.includes(picked) ? picked : first;
  useEffect(() => {
    setWhole(false);
    setAt(0);
  }, [answer, look, filter, search]);

  const cookies = useMemo(() => cookiesOf(answer.headers, answer.url), [answer]);
  const found = useMemo(() => {
    if (!filter?.trim() || !tree) return null;
    const root = JsonView.parse(answer.text);
    if (!root) return 'This JSON is too long to filter.';
    const nodes = findPath(root, filter);
    if (typeof nodes === 'string') return nodes;
    return { count: nodes.length, text: nodes.length ? `[\n  ${nodes.map((n) => JsonView.format(n).replace(/\n/g, '\n  ')).join(',\n  ')}\n]` : '[]' };
  }, [answer, filter, tree]);
  const filtered = look === 'pretty' && found && typeof found === 'object' ? found.text : null;
  const text = useMemo(() => {
    if (look === 'hex') {
      const bytes = bytesOf(answer);
      return hexText(bytes.subarray(0, whole ? undefined : HEX));
    }
    if (look === 'base64') return answer.data || btoa(Array.from(bytesOf(answer), (b) => String.fromCharCode(b)).join(''));
    return look === 'pretty' ? (filtered ?? pretty ?? '') : answer.text;
  }, [answer, look, whole, filtered, pretty]);
  const table = useMemo(() => {
    if (look !== 'preview' || !tree) return null;
    const root = JsonView.parse(answer.text);
    return root && jsonTable(root);
  }, [answer, look, tree]);

  const shown = whole || look === 'hex' ? text : text.slice(0, SHOWN);
  const cut = look === 'hex' ? !whole && answer.size > HEX : shown.length < text.length;
  const searchable = look !== 'preview';
  const wanted = searchable ? (search ?? '') : '';
  const places = useMemo(() => findAll(shown, wanted), [shown, wanted]);
  const asTree = look === 'pretty' && tree && !wanted;
  const mark = useRef<HTMLElement>(null);
  useEffect(() => {
    // Not returned: it is a promise in newer browsers, which React would call.
    mark.current?.scrollIntoView({ block: 'nearest' });
  }, [at, places]);

  const save = () => {
    const name = decodeURIComponent(/\/([^/?#]+)(?:[?#]|$)/.exec(answer.url.replace(/^https?:\/\/[^/]*/, ''))?.[1].replace(/%(?![0-9a-f]{2})/gi, '') || 'answer');
    const ending = /\.\w+$/.test(name) ? '' : pretty !== null ? '.json' : html ? '.html' : answer.data ? '.bin' : '.txt';
    triggerBlobDownload(new Blob([bytesOf(answer)]), name + ending);
  };
  const copy = () => {
    const all = view === 'headers' ? answer.headers.map((h) => `${h.name}: ${h.value}`).join('\n') : view === 'cookies' ? cookies.map((c) => `${c.name}=${c.value}`).join('\n') : look === 'preview' ? answer.text : text;
    void writeClipboard(all).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  const step = (by: number) => setAt((i) => (places.length ? (i + by + places.length) % places.length : 0));
  const tab = (id: typeof view, label: string, count?: number) => (
    <button type="button" role="tab" aria-selected={view === id} className={`tab-item${view === id ? ' active' : ''}`} onClick={() => setView(id)}>
      {label}
      {count ? <span className="http-mark">{count}</span> : null}
    </button>
  );
  const icon = (label: string, content: JSX.Element, run: () => void, on?: boolean) => (
    <button type="button" className={`btn btn-icon btn-ghost${on ? ' on' : ''}`} title={label} aria-label={label} aria-pressed={on} onClick={run}>
      {content}
    </button>
  );

  return (
    <div
      className="http-answer"
      onKeyDown={(e) => {
        if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'f' || view !== 'body' || !searchable) return;
        e.preventDefault();
        e.stopPropagation();
        setSearch((s) => s ?? '');
      }}
    >
      <div className="http-line http-answer-head">
        <div className="http-parts" role="tablist" aria-label="Answer">
          {tab('body', 'Body')}
          {tab('cookies', 'Cookies', cookies.length)}
          {tab('headers', 'Headers', answer.headers.length)}
        </div>
        <span className="http-gap" />
        <div className="http-facts">
          <span className={`http-status s${Math.floor(answer.status / 100)}`} role="status">
            {answer.status} {answer.statusText}
          </span>
          <span>{answer.durationMs} ms</span>
          <span>{sizeText(answer.size)}</span>
          <span className="proto">{answer.proto}</span>
          {answer.redirects > 0 && (
            <span title={answer.url}>
              {answer.redirects} {answer.redirects === 1 ? 'redirect' : 'redirects'}
            </span>
          )}
        </div>
      </div>
      <div className="http-line http-answer-tools">
        {view === 'body' && answer.size > 0 && (
          <>
            <select
              className="input http-raw-kind"
              aria-label="Show the body as"
              value={look === 'hex' || look === 'base64' ? look : 'auto'}
              onChange={(e) => setLook(e.target.value === 'auto' ? first : (e.target.value as Look))}
            >
              {kind !== 'Binary' && <option value="auto">{kind}</option>}
              <option value="hex">Hex</option>
              <option value="base64">Base64</option>
            </select>
            {look !== 'hex' &&
              look !== 'base64' &&
              looks.length > 3 &&
              (['pretty', 'raw', 'preview'] as const)
                .filter((l) => looks.includes(l))
                .map((l) => (
                  <button key={l} type="button" className={`btn btn-ghost${look === l ? ' on' : ''}`} aria-pressed={look === l} onClick={() => setLook(l)}>
                    {l === 'pretty' ? 'Pretty' : l === 'raw' ? 'Raw' : 'Preview'}
                  </button>
                ))}
          </>
        )}
        <span className="http-gap" />
        {view === 'body' && asTree && <div ref={setBar} className="jv http-depth" />}
        {view === 'body' && look === 'pretty' && tree && icon('Filter with a path, such as $.items[*].id', <FilterIcon size={14} />, () => setFilter((f) => (f === null ? '$' : null)), filter !== null)}
        {view === 'body' && searchable && answer.size > 0 && icon('Search in the answer', <SearchIcon size={14} />, () => setSearch((s) => (s === null ? '' : null)), search !== null)}
        {icon(copied ? 'Copied' : 'Copy', copied ? <span className="http-copied">✓</span> : <CopyIcon size={14} />, copy)}
        {icon('Save the answer to a file', <DownloadIcon size={14} />, save)}
      </div>
      {view === 'body' && filter !== null && look === 'pretty' && tree && (
        <div className="http-line http-find">
          <input
            className="input"
            aria-label="Filter"
            placeholder="$.items[*].id, $..id, $.items[?(@.price > 50)]"
            autoFocus
            spellCheck={false}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setFilter(null)}
          />
          <span role="status" className={typeof found === 'string' ? 'bad' : ''}>
            {typeof found === 'string' ? found : found ? `${found.count} found` : ''}
          </span>
          {icon('Close the filter', <CloseIcon size={10} />, () => setFilter(null))}
        </div>
      )}
      {view === 'body' && search !== null && searchable && (
        <div className="http-line http-find">
          <input
            className="input"
            aria-label="Search in the answer"
            placeholder="Search in the answer"
            autoFocus
            spellCheck={false}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSearch(null);
              if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }}
          />
          <span role="status">{wanted && (places.length ? `${at + 1} of ${places.length}${places.length === 1000 ? '+' : ''}` : 'Nothing found')}</span>
          {icon('The one before', <ChevronUpIcon size={13} />, () => step(-1))}
          {icon('The next one', <ChevronDownIcon size={13} />, () => step(1))}
          {icon('Close the search', <CloseIcon size={10} />, () => setSearch(null))}
        </div>
      )}
      {missing}
      {answer.cut && <div className="http-note">{CUT[answer.cut]}</div>}
      {view === 'headers' ? (
        <dl className="http-headers">
          {answer.headers.map((h, i) => (
            <div key={i}>
              <dt>{h.name}</dt>
              <dd>{h.value}</dd>
            </div>
          ))}
        </dl>
      ) : view === 'cookies' ? (
        cookies.length ? (
          <Table
            table={{
              columns: ['Name', 'Value', 'Domain', 'Path', 'Expires', 'HttpOnly', 'Secure', 'SameSite'],
              rows: cookies.map((c) => [c.name, c.value, c.domain, c.path, c.expires, c.httpOnly ? 'Yes' : 'No', c.secure ? 'Yes' : 'No', c.sameSite]),
              count: cookies.length,
            }}
          />
        ) : (
          <div className="http-empty">The answer sets no cookie.</div>
        )
      ) : answer.size === 0 ? (
        <div className="http-empty">The answer has no body.</div>
      ) : look === 'preview' ? (
        image ? (
          <div className="http-image">
            <img src={`data:${type};base64,${answer.data}`} alt="The answer" />
          </div>
        ) : html ? (
          <>
            <iframe className="http-page" title="The answer as a page" sandbox="" referrerPolicy="no-referrer" srcDoc={page(answer.text)} />
            <div className="form-hint-plain">Scripts, and pictures and styles from other addresses, are left out.</div>
          </>
        ) : table ? (
          <Table table={table} />
        ) : (
          <div className="http-empty">There is nothing in it to show as a table.</div>
        )
      ) : asTree && typeof found !== 'string' ? (
        <JsonTree className="http-json" text={filtered ?? answer.text} barIn={bar} />
      ) : (
        <>
          {kind === 'Binary' && <div className="form-hint-plain">Not text ({type || 'no type given'}). It can be saved to a file.</div>}
          <pre className="http-body" tabIndex={0}>
            <Marked text={shown} json={look === 'pretty'} places={places} length={wanted.length} at={at} mark={mark} />
          </pre>
          {cut && (
            <div className="http-note">
              {look === 'hex' ? `The first ${sizeText(HEX)} are shown.` : `${Math.round((shown.length / text.length) * 100)}% is shown.`}{' '}
              <button type="button" className="btn" onClick={() => setWhole(true)}>
                Show all
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Table({ table }: { table: JsonTable }) {
  return (
    <div className="http-table" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {table.columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j} title={v.length > 40 ? v.slice(0, 1000) : undefined}>
                  {v.slice(0, 300)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.count > table.rows.length && (
        <p className="http-none">
          The first {table.rows.length} of {table.count} are shown.
        </p>
      )}
    </div>
  );
}

interface MarkedProps {
  text: string;
  json: boolean;
  places: number[];
  length: number;
  at: number;
  mark: React.RefObject<HTMLElement>;
}

/** Text with its JSON colored, or, while something is searched, with the places where it was found. */
function Marked({ text, json, places, length, at, mark }: MarkedProps) {
  const colored = useMemo(() => (json && !places.length && text.length <= SHOWN ? jsonParts(text) : null), [text, json, places]);
  if (colored) {
    return (
      <>
        {colored.map((p, i) =>
          p.kind ? (
            <span key={i} className={`j-${p.kind}`}>
              {p.text}
            </span>
          ) : (
            p.text
          ),
        )}
      </>
    );
  }
  let from = 0;
  return (
    <>
      {places.map((p, i) => {
        const before = text.slice(from, p);
        from = p + length;
        return [
          before,
          <mark key={p} ref={i === at ? mark : undefined} className={i === at ? 'at' : ''}>
            {text.slice(p, from)}
          </mark>,
        ];
      })}
      {text.slice(from)}
    </>
  );
}
