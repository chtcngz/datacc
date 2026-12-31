import { useMemo, useState } from 'react';
import { writeClipboard } from '../clipboard';
import { CODE, codeOf } from '../httpCode';
import type { HttpDraft, HttpRow } from '../httpRequest';
import { CloseIcon } from './Icons';

interface HttpCodeProps {
  draft: HttpDraft;
  vars: HttpRow[];
  language: string;
  onLanguage: (id: string) => void;
  onClose: () => void;
}

/** The request as a command or as code. Logins are hidden on the screen and are in what is copied. */
export function HttpCode({ draft, vars, language, onLanguage, onClose }: HttpCodeProps) {
  const [copied, setCopied] = useState('');
  const id = CODE.some((c) => c.id === language) ? language : CODE[0].id;
  const shown = useMemo(() => codeOf(draft, vars, id, true), [draft, vars, id]);
  const copy = () => {
    const whole = codeOf(draft, vars, id);
    if (!('code' in whole)) return;
    void writeClipboard(whole.code).then(
      () => setCopied('Copied, with the login and the values of the environment in it.'),
      () => setCopied('The browser did not allow copying.'),
    );
  };
  return (
    <aside className="http-code" aria-label="Code">
      <div className="http-line">
        <b>Code</b>
        <span className="http-gap" />
        <button type="button" className="btn btn-icon btn-ghost" aria-label="Close the code" onClick={onClose}>
          <CloseIcon size={10} />
        </button>
      </div>
      <div className="http-line">
        <select
          className="input"
          aria-label="Language"
          value={id}
          onChange={(e) => {
            setCopied('');
            onLanguage(e.target.value);
          }}
        >
          {CODE.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        <button type="button" className="btn" disabled={!('code' in shown)} onClick={copy}>
          Copy
        </button>
      </div>
      {copied && (
        <div className="form-hint-plain" role="status">
          {copied}
        </div>
      )}
      {'code' in shown ? (
        <pre className="http-body" tabIndex={0}>
          {shown.code}
        </pre>
      ) : (
        <div className="http-empty">{shown.problem}</div>
      )}
    </aside>
  );
}
