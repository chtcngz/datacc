import { useLayoutEffect, useRef } from 'react';
import { addressOf, draftTitle, readAddress, type HttpDraft, type Variables } from '../httpRequest';
import { keyHint } from '../keyHint';
import { HttpMethod } from './HttpMethod';
import { PlayIcon } from './Icons';

const NAME = /(\{\{\s*[^{}\s]+\s*\}\})/;

/** The address, with its variables marked: a layer under the field has the same text in color. */
function HttpAddress({ value, vars, onChange, onCurl }: { value: string; vars: Variables; onChange: (text: string) => void; onCurl: (text: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const follow = () => {
    if (field.current && layer.current) layer.current.scrollLeft = field.current.scrollLeft;
  };
  useLayoutEffect(follow, [value]);
  const query = value.indexOf('?');
  let at = 0;
  return (
    <div className="http-address">
      <div ref={layer} className="http-address-layer" aria-hidden="true">
        {value.split(NAME).map((part, i) => {
          const start = at;
          at += part.length;
          if (i % 2) {
            const name = part.slice(2, -2).trim();
            const known = name === '$guid' || name === '$timestamp' || Object.hasOwn(vars, name);
            return (
              <span key={i} className={known ? 'var' : 'var unknown'}>
                {part}
              </span>
            );
          }
          const cut = query < 0 ? part.length : Math.min(part.length, Math.max(0, query - start));
          return (
            <span key={i}>
              {part.slice(0, cut)}
              <span className="query">{part.slice(cut)}</span>
            </span>
          );
        })}
      </div>
      <input
        ref={field}
        className="input http-url"
        aria-label="Address"
        placeholder="https://api.example.org/orders, {{base}}/orders, or paste a curl command"
        value={value}
        spellCheck={false}
        autoComplete="off"
        autoFocus
        onScroll={follow}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text');
          if (!/^\s*curl\s/i.test(text)) return;
          e.preventDefault();
          onCurl(text);
        }}
      />
    </div>
  );
}

interface HttpRequestBarProps {
  draft: HttpDraft;
  /** The collection it is saved in. */
  collection?: string;
  vars: Variables;
  sending: boolean;
  code: boolean;
  beside: boolean;
  onChange: (patch: Partial<HttpDraft>) => void;
  onSend: () => void;
  onCancel: () => void;
  onSave: () => void;
  onCode: () => void;
  onBeside: () => void;
  onCurl: (text: string) => void;
}

export function HttpRequestBar({ draft, collection, vars, sending, code, beside, onChange, onSend, onCancel, onSave, onCode, onBeside, onCurl }: HttpRequestBarProps) {
  const path = collection ? [collection, ...(draft.folder ?? '').split(' / ').filter(Boolean)] : [];
  return (
    <form
      className="http-request-head"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sending) onSend();
      }}
    >
      <div className="http-line http-crumbs">
        <span className="http-path" title={[...path, draftTitle(draft)].join(' / ')}>
          {path.map((p, i) => (
            <span key={i}>{p} / </span>
          ))}
          <b>{draftTitle(draft)}</b>
        </span>
        <button type="button" className="btn" onClick={onSave} title={keyHint('Save into a collection (Ctrl+S)')}>
          Save
        </button>
        <button type="button" className={`btn btn-ghost${code ? ' on' : ''}`} aria-pressed={code} onClick={onCode} title="This request as a curl command, or as code">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />
          </svg>
          Code
        </button>
        <button type="button" className="btn btn-icon btn-ghost" onClick={onBeside} title={beside ? 'Show the answer under the request' : 'Show the answer beside the request'} aria-label={beside ? 'Show the answer under the request' : 'Show the answer beside the request'}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
            <rect x="2" y="3" width="12" height="10" rx="1.5" />
            <path d={beside ? 'M2 8h12' : 'M8 3v10'} />
          </svg>
        </button>
      </div>
      <div className="http-line">
        <div className="http-url-capsule">
          <HttpMethod value={draft.method} onChange={(method) => onChange({ method })} />
          <span className="http-capsule-sep" aria-hidden="true" />
          <HttpAddress value={addressOf(draft)} vars={vars} onChange={(text) => onChange(readAddress(text, draft.params))} onCurl={onCurl} />
        </div>
        {/* Keys: were it one element, the click on Cancel would end as one on Send, and send again. */}
        {sending ? (
          <button key="cancel" type="button" className="btn btn-danger http-send-btn" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <button key="send" type="submit" className="btn btn-execute http-send-btn" title={keyHint('Send request (Ctrl+Enter)')}>
            <PlayIcon size={11} />
            <span>Send</span>
          </button>
        )}
      </div>
    </form>
  );
}
