import { useMemo, useState } from 'react';
import { writeClipboard } from '../clipboard';
import { jsonParts, prettyJson, sizeText, type HttpAnswer } from '../httpRequest';
import { triggerBlobDownload } from '../sqlPreview';
import { HttpIcon } from './Icons';
import { JsonTree, isJsonText } from './JsonView';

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

export function HttpAnswerView({ outcome, sending }: { outcome?: HttpOutcome; sending: boolean }) {
  const [view, setView] = useState<'body' | 'headers'>('body');
  const [raw, setRaw] = useState(false);
  const [whole, setWhole] = useState<HttpAnswer | null>(null);
  const [copied, setCopied] = useState(false);
  const answer = outcome?.answer;
  const pretty = useMemo(() => (answer && !answer.data ? prettyJson(answer.text) : null), [answer]);
  const tree = useMemo(() => (answer && !answer.data && isJsonText(answer.text) ? answer.text : null), [answer]);
  const text = (raw ? null : pretty) ?? answer?.text ?? '';
  const shown = whole === answer ? text : text.slice(0, SHOWN);
  const colored = useMemo(() => (pretty !== null && !raw && shown.length <= SHOWN ? jsonParts(shown) : null), [pretty, raw, shown]);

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
          <h3>Ready to send</h3>
          <p>Paste any <code>curl</code> command directly into the address bar or use <code>{'{{variables}}'}</code> from your active environment.</p>
          <div className="empty-state-chips">
            <span>Zero Browser CORS</span>
            <span>Docker Internal DNS</span>
            <span>Postman Import</span>
          </div>
        </div>
      </div>
    );
  }
  const missing = outcome.missing.length > 0 && (
    <div className="http-note">
      No value in the chosen environment, sent as written: {outcome.missing.map((m) => `{{${m}}}`).join(', ')}
    </div>
  );
  if (!answer) {
    return (
      <div className="http-answer">
        {missing}
        <div className="form-error" role="alert">
          {outcome.error}
        </div>
      </div>
    );
  }
  const type = answer.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value.split(';')[0].trim() ?? '';
  const save = () => {
    const name = decodeURIComponent(/\/([^/?#]+)(?:[?#]|$)/.exec(answer.url.replace(/^https?:\/\/[^/]*/, ''))?.[1].replace(/%(?![0-9a-f]{2})/gi, '') || 'answer');
    const ending = /\.\w+$/.test(name) ? '' : pretty !== null ? '.json' : type === 'text/html' ? '.html' : answer.data ? '.bin' : '.txt';
    triggerBlobDownload(new Blob([bytesOf(answer)]), name + ending);
  };

  return (
    <div className="http-answer">
      <div className="http-line http-answer-head">
        <div className="http-meta-pills">
          <span className={`http-status s${Math.floor(answer.status / 100)}`} role="status">
            {answer.status} {answer.statusText}
          </span>
          <span className="http-fact-pill status-mono">{answer.durationMs} ms</span>
          <span className="http-fact-pill status-mono">{sizeText(answer.size)}</span>
          <span className="http-fact-pill status-mono">{answer.proto}</span>
          {answer.redirects > 0 && (
            <span className="http-fact-pill" title={answer.url}>
              {answer.redirects} {answer.redirects === 1 ? 'redirect' : 'redirects'}
            </span>
          )}
        </div>
        <span className="http-gap" />
        <button type="button" className={`tab-item${view === 'body' ? ' active' : ''}`} onClick={() => setView('body')}>
          Body
        </button>
        <button type="button" className={`tab-item${view === 'headers' ? ' active' : ''}`} onClick={() => setView('headers')}>
          Headers <span className="http-mark">{answer.headers.length}</span>
        </button>
        {pretty !== null && (
          <button type="button" className="btn" aria-pressed={raw} onClick={() => setRaw((r) => !r)}>
            {raw ? 'Formatted' : 'As received'}
          </button>
        )}
        {!answer.data && (view === 'headers' || tree === null || raw) && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              void writeClipboard(text).then(
                () => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                },
                () => {},
              )
            }
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
        <button type="button" className="btn" onClick={save}>
          Save
        </button>
      </div>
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
      ) : answer.data ? (
        /^image\/(png|jpeg|gif|webp|avif|bmp|x-icon)$/.test(type) ? (
          <div className="http-image">
            <img src={`data:${type};base64,${answer.data}`} alt="The answer" />
          </div>
        ) : (
          <div className="http-empty">Not text ({type || 'no type given'}). Save it to a file.</div>
        )
      ) : answer.size === 0 ? (
        <div className="http-empty">The answer has no body.</div>
      ) : tree !== null && !raw ? (
        <JsonTree className="http-json" text={tree} />
      ) : (
        <>
          <pre className="http-body" tabIndex={0}>
            {colored
              ? colored.map((p, i) =>
                  p.kind ? (
                    <span key={i} className={`j-${p.kind}`}>
                      {p.text}
                    </span>
                  ) : (
                    p.text
                  ),
                )
              : shown}
          </pre>
          {shown.length < text.length && (
            <div className="http-note">
              {Math.round((shown.length / text.length) * 100)}% is shown.{' '}
              <button type="button" className="btn" onClick={() => setWhole(answer)}>
                Show all
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
