import { useState } from 'react';
import { JsonEditor } from './JsonEditor';
import { METHODS, prettyJson, type HttpAuth, type HttpDraft } from '../httpRequest';
import { HttpRows, MAX_FILE, readHttpFile } from './HttpRows';
import { PlayIcon } from './Icons';
import { keyHint } from '../keyHint';

type Part = 'params' | 'headers' | 'auth' | 'body' | 'options';

interface HttpRequestEditorProps {
  draft: HttpDraft;
  sending: boolean;
  onChange: (patch: Partial<HttpDraft>) => void;
  onSend: () => void;
  onCancel: () => void;
  onSave: () => void;
  onCopyCurl: () => void;
  /** A curl command was pasted into the address. Tells whether it has a body. */
  onCurl: (text: string) => boolean;
}

const AUTH_LABEL: Record<HttpAuth['type'], string> = { none: 'None', bearer: 'Bearer token', basic: 'User and password (Basic)', key: 'API key' };
const BODY_LABEL: Record<HttpDraft['bodyType'], string> = {
  none: 'None', json: 'JSON', text: 'Text', form: 'Form (urlencoded)', multipart: 'Form with files (multipart)', file: 'A file',
};

export function HttpRequestEditor({ draft, sending, onChange, onSend, onCancel, onSave, onCopyCurl, onCurl }: HttpRequestEditorProps) {
  const [part, setPart] = useState<Part>(draft.bodyType === 'none' ? 'params' : 'body');
  const [problem, setProblem] = useState('');
  const count = (rows: { on: boolean; key: string }[]) => rows.filter((r) => r.on && r.key).length;
  const parts: [Part, string, number | boolean][] = [
    ['params', 'Params', count(draft.params)],
    ['headers', 'Headers', count(draft.headers)],
    ['auth', 'Login', draft.auth.type !== 'none'],
    ['body', 'Body', draft.bodyType !== 'none'],
    ['options', 'Options', draft.noRedirects || draft.skipVerify || draft.timeoutSec !== 30],
  ];
  const auth = (patch: Partial<HttpAuth>) => onChange({ auth: { ...draft.auth, ...patch } });
  const field = (key: 'token' | 'user' | 'password' | 'keyName' | 'keyValue', label: string, secret = false) => (
    <div className="form-field">
      <label htmlFor={`http-${key}`}>{label}</label>
      <input id={`http-${key}`} className="input" type={secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={draft.auth[key]} onChange={(e) => auth({ [key]: e.target.value })} />
    </div>
  );

  return (
    <form
      className="http-request"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sending) onSend();
      }}
      onKeyDown={(e) => {
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl && e.key === 'Enter' && !sending) {
          e.preventDefault();
          onSend();
        }
        if (ctrl && e.key.toLowerCase() === 's') {
          e.preventDefault();
          onSave();
        }
      }}
    >
      <div className="http-line http-request-bar">
        <div className="http-url-capsule">
          <input
            className={`input http-method m-${draft.method.toLowerCase()}`}
            list="http-methods"
            aria-label="Method"
            value={draft.method}
            spellCheck={false}
            onChange={(e) => onChange({ method: e.target.value.toUpperCase() })}
          />
          <datalist id="http-methods">
            {METHODS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <span className="http-capsule-sep" aria-hidden="true" />
          <input
            className="input http-url"
            aria-label="Address"
            placeholder="https://api.example.org/orders, {{base}}/orders, or paste a curl command"
            value={draft.url}
            spellCheck={false}
            autoComplete="off"
            autoFocus
            onChange={(e) => onChange({ url: e.target.value })}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text');
              if (!/^\s*curl\s/i.test(text)) return;
              e.preventDefault();
              if (onCurl(text)) setPart('body');
            }}
          />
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
        <button type="button" className="btn" onClick={onSave} title={keyHint('Save into a collection (Ctrl+S)')}>
          Save
        </button>
        <button type="button" className="btn" onClick={onCopyCurl} title="Copy as a curl command, with its login">
          Copy curl
        </button>
      </div>

      <div className="http-parts" role="tablist">
        {parts.map(([id, label, mark]) => (
          <button key={id} type="button" role="tab" aria-selected={part === id} className={`tab-item${part === id ? ' active' : ''}`} onClick={() => setPart(id)}>
            {label}
            {mark ? <span className="http-mark">{mark === true ? '•' : mark}</span> : null}
          </button>
        ))}
      </div>

      <div className="http-part">
        {part === 'params' && <HttpRows label="Params" rows={draft.params} onChange={(params) => onChange({ params })} />}
        {part === 'headers' && <HttpRows label="Headers" rows={draft.headers} onChange={(headers) => onChange({ headers })} />}
        {part === 'auth' && (
          <div className="form-grid http-narrow">
            <select className="input" aria-label="Login" value={draft.auth.type} onChange={(e) => auth({ type: e.target.value as HttpAuth['type'] })}>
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
            <div className="http-line">
              <select className="input http-body-type" aria-label="Kind of body" value={draft.bodyType} onChange={(e) => onChange({ bodyType: e.target.value as HttpDraft['bodyType'] })}>
                {Object.entries(BODY_LABEL).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              {draft.bodyType === 'json' && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const pretty = prettyJson(draft.text);
                    setProblem(pretty === null ? 'This is not valid JSON.' : '');
                    if (pretty !== null) onChange({ text: pretty });
                  }}
                >
                  Format
                </button>
              )}
            </div>
            {draft.bodyType === 'json' && <JsonEditor label="Body" value={draft.text} onChange={(text) => onChange({ text })} />}
            {draft.bodyType === 'text' && (
              <textarea className="input http-text" aria-label="Body" spellCheck={false} value={draft.text} onChange={(e) => onChange({ text: e.target.value })} />
            )}
            {(draft.bodyType === 'form' || draft.bodyType === 'multipart') && (
              <HttpRows label="Form" rows={draft.form} files={draft.bodyType === 'multipart'} onProblem={setProblem} onChange={(form) => onChange({ form })} />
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
    </form>
  );
}
