import { useState } from 'react';
import { JsonEditor } from './JsonEditor';
import { pathRows, prettyJson, type HttpAuth, type HttpDraft } from '../httpRequest';
import { HttpPathRows, HttpRows, MAX_FILE, readHttpFile } from './HttpRows';

export type HttpPart = 'params' | 'headers' | 'auth' | 'body' | 'options';

interface HttpRequestEditorProps {
  draft: HttpDraft;
  part: HttpPart;
  onPart: (part: HttpPart) => void;
  onChange: (patch: Partial<HttpDraft>) => void;
}

const AUTH_LABEL: Record<HttpAuth['type'], string> = { none: 'No auth', bearer: 'Bearer token', basic: 'Basic (user and password)', key: 'API key' };

// Named as in Postman, whose users look for these words. JSON is one kind of raw there.
const BODIES = [
  ['none', 'none', 'No body'],
  ['multipart', 'form-data', 'Fields and files (multipart)'],
  ['form', 'x-www-form-urlencoded', 'Fields, as a form on a page sends them'],
  ['raw', 'raw', 'JSON or other text'],
  ['file', 'binary', 'A file'],
  ['graphql', 'GraphQL', 'A GraphQL query with its variables'],
] as const;
const RAW_LABEL = { json: 'JSON', text: 'Text', xml: 'XML', html: 'HTML', javascript: 'JavaScript' };

export function HttpRequestEditor({ draft, part, onPart, onChange }: HttpRequestEditorProps) {
  const [problem, setProblem] = useState('');
  const inPath = pathRows(draft);
  const count = (rows: { on: boolean; key: string }[]) => rows.filter((r) => r.on && r.key).length;
  const parts: [HttpPart, string, number | boolean][] = [
    ['params', 'Params', count(draft.params) + inPath.length],
    ['auth', 'Authorization', draft.auth.type !== 'none'],
    ['headers', 'Headers', count(draft.headers)],
    ['body', 'Body', draft.bodyType !== 'none'],
    ['options', 'Settings', draft.noRedirects || draft.skipVerify || draft.timeoutSec !== 30],
  ];
  const kind = draft.bodyType === 'json' || draft.bodyType === 'text' ? 'raw' : draft.bodyType;
  const setRaw = (raw: keyof typeof RAW_LABEL) => {
    setProblem('');
    onChange(raw === 'json' ? { bodyType: 'json', textKind: undefined } : { bodyType: 'text', textKind: raw });
  };
  const setKind = (next: typeof kind) => {
    setProblem('');
    // JSON first: it is what most requests with a text send.
    onChange({ bodyType: next === 'raw' ? (draft.textKind ? 'text' : 'json') : next });
  };
  const auth = (patch: Partial<HttpAuth>) => onChange({ auth: { ...draft.auth, ...patch } });
  const field = (key: 'token' | 'user' | 'password' | 'keyName' | 'keyValue', label: string, secret = false) => (
    <div className="form-field">
      <label htmlFor={`http-${key}`}>{label}</label>
      <input id={`http-${key}`} className="input" type={secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={draft.auth[key]} onChange={(e) => auth({ [key]: e.target.value })} />
    </div>
  );

  return (
    <div className="http-request">
      <div className="http-parts" role="tablist">
        {parts.map(([id, label, mark]) => (
          <button key={id} type="button" role="tab" aria-selected={part === id} className={`tab-item${part === id ? ' active' : ''}`} onClick={() => onPart(id)}>
            {label}
            {mark ? <span className="http-mark">{mark === true ? '•' : mark}</span> : null}
          </button>
        ))}
      </div>

      <div className="http-part">
        {part === 'params' && (
          <>
            {inPath.length > 0 && <HttpPathRows rows={inPath} onChange={(path) => onChange({ path })} />}
            <HttpRows label="Params" rows={draft.params} notes bulk onChange={(params) => onChange({ params })} />
          </>
        )}
        {part === 'headers' && <HttpRows label="Headers" rows={draft.headers} notes bulk onChange={(headers) => onChange({ headers })} />}
        {part === 'auth' && (
          <div className="form-grid http-narrow">
            <select className="input" aria-label="Kind of authorization" value={draft.auth.type} onChange={(e) => auth({ type: e.target.value as HttpAuth['type'] })}>
              {Object.entries(AUTH_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            {draft.auth.type === 'bearer' && field('token', 'Token', true)}
            {draft.auth.type === 'basic' && (
              <div className="form-row form-row-even">
                {field('user', 'User')}
                {field('password', 'Password', true)}
              </div>
            )}
            {draft.auth.type === 'key' && (
              <>
                <div className="form-row form-row-even">
                  {field('keyName', 'Name')}
                  {field('keyValue', 'Key', true)}
                </div>
                <select className="input" aria-label="Where the key is sent" value={draft.auth.keyIn} onChange={(e) => auth({ keyIn: e.target.value as HttpAuth['keyIn'] })}>
                  <option value="header">In a header</option>
                  <option value="query">In the address</option>
                </select>
              </>
            )}
          </div>
        )}
        {part === 'body' && (
          <>
            <div className="http-line http-kinds">
              <div className="http-kind-radios" role="radiogroup" aria-label="Kind of body">
                {BODIES.map(([id, label, title]) => (
                  <label key={id} title={title}>
                    <input type="radio" name="http-body" checked={kind === id} onChange={() => setKind(id)} />
                    {label}
                  </label>
                ))}
              </div>
              <select className="input http-kind-select" aria-label="Kind of body" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                {BODIES.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              {kind === 'raw' && (
                <select
                  className="input http-raw-kind"
                  aria-label="Kind of text"
                  value={draft.bodyType === 'json' ? 'json' : (draft.textKind ?? 'text')}
                  onChange={(e) => setRaw(e.target.value as keyof typeof RAW_LABEL)}
                >
                  {Object.entries(RAW_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              )}
              <span className="http-gap" />
              {draft.bodyType === 'json' && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    const pretty = prettyJson(draft.text);
                    setProblem(pretty === null ? 'This is not valid JSON.' : '');
                    if (pretty !== null) onChange({ text: pretty });
                  }}
                >
                  Beautify
                </button>
              )}
            </div>
            {draft.bodyType === 'json' && <JsonEditor label="Body" value={draft.text} onChange={(text) => onChange({ text })} />}
            {draft.bodyType === 'text' && (
              <textarea className="input http-text" aria-label="Body" spellCheck={false} value={draft.text} onChange={(e) => onChange({ text: e.target.value })} />
            )}
            {draft.bodyType === 'graphql' && (
              <div className="http-graphql">
                <label>
                  Query
                  <textarea className="input http-text" aria-label="GraphQL query" spellCheck={false} placeholder={'query Orders($first: Int) {\n  orders(first: $first) { id status }\n}'} value={draft.text} onChange={(e) => onChange({ text: e.target.value })} />
                </label>
                <div>
                  Variables
                  <JsonEditor label="GraphQL variables" value={draft.variables ?? ''} onChange={(variables) => onChange({ variables })} />
                </div>
              </div>
            )}
            {(draft.bodyType === 'form' || draft.bodyType === 'multipart') && (
              <HttpRows label="Form" rows={draft.form} notes bulk={draft.bodyType === 'form'} files={draft.bodyType === 'multipart'} onProblem={setProblem} onChange={(form) => onChange({ form })} />
            )}
            {draft.bodyType === 'file' && (
              <div className="http-line">
                <label className="btn redis-tls-file">
                  Choose file…
                  <input
                    type="file"
                    aria-label="Body file"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setProblem(file.size > MAX_FILE ? `${file.name} is larger than 20 MB.` : '');
                      if (file.size <= MAX_FILE) void readHttpFile(file).then((f) => onChange({ file: f }), () => setProblem(`${file.name} could not be read.`));
                    }}
                  />
                </label>
                <span className="http-file-name">
                  {draft.file ? `${draft.file.name}${draft.file.data ? '' : ' (choose again)'}` : 'No file'}
                </span>
              </div>
            )}
            {problem && <div className="form-error">{problem}</div>}
          </>
        )}
        {part === 'options' && (
          <div className="form-grid http-narrow">
            <div className="form-field">
              <label htmlFor="http-timeout">Wait for the answer at most (seconds, up to 300)</label>
              <input id="http-timeout" className="input" type="number" min={1} max={300} value={draft.timeoutSec} onChange={(e) => onChange({ timeoutSec: Number(e.target.value) })} />
            </div>
            <label className="system-toggle">
              <input type="checkbox" checked={!draft.noRedirects} onChange={(e) => onChange({ noRedirects: !e.target.checked })} />
              <span>Follow redirects</span>
            </label>
            <label className="system-toggle">
              <input type="checkbox" checked={draft.skipVerify} onChange={(e) => onChange({ skipVerify: e.target.checked })} />
              <span>Accept any certificate, such as a self-signed one</span>
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
