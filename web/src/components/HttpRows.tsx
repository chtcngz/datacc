import { useState } from 'react';
import { rowsToText, textToRows, type HttpFile, type HttpRow } from '../httpRequest';
import { CloseIcon } from './Icons';

export function readHttpFile(file: File): Promise<HttpFile> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done({ name: file.name, type: file.type, data: String(reader.result).replace(/^[^,]*,/, '') });
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(file);
  });
}

export const MAX_FILE = 20 << 20;

interface HttpRowsProps {
  rows: HttpRow[];
  onChange: (rows: HttpRow[]) => void;
  label: string;
  /** Fields may be files. */
  files?: boolean;
  /** Values may be marked as secret. */
  secrets?: boolean;
  /** Each row has a description. */
  notes?: boolean;
  /** The rows can be edited as one text. */
  bulk?: boolean;
  onProblem?: (text: string) => void;
}

/** Names and values, with an empty row at the end to write the next one. */
export function HttpRows({ rows, onChange, label, files, secrets, notes, bulk, onProblem }: HttpRowsProps) {
  // The text while it is edited: rows made from it would change it under the cursor.
  const [text, setText] = useState<string | null>(null);
  const set = (i: number, patch: Partial<HttpRow>) => {
    if (i === rows.length) return onChange([...rows, { on: true, key: '', value: '', ...patch }]);
    onChange(
      rows.map((r, j) => {
        if (j !== i) return r;
        const { raw, note, ...rest } = { ...r, ...patch };
        // What was typed in the address no longer holds once the name or the value is another one.
        const same = !('key' in patch) && !('value' in patch);
        return { ...rest, ...(note ? { note } : {}), ...(same && raw !== undefined ? { raw } : {}) };
      }),
    );
  };
  const bulkButton = bulk && (
    <button type="button" className="btn btn-ghost http-bulk" onClick={() => setText(text === null ? rowsToText(rows) : null)}>
      {text === null ? 'Bulk edit' : 'Edit as a table'}
    </button>
  );
  if (text !== null) {
    return (
      <div className="http-bulk-edit">
        <div className="http-line">
          <span className="form-hint-plain">One on each line, name: value. A line that starts with // is not sent.</span>
          <span className="http-gap" />
          {bulkButton}
        </div>
        <textarea
          className="input http-text"
          aria-label={`${label} as text`}
          spellCheck={false}
          autoFocus
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onChange(textToRows(e.target.value, rows));
          }}
        />
      </div>
    );
  }

  return (
    <div className={`http-rows${notes ? ' with-notes' : ''}`} role="group" aria-label={label}>
      <div className="http-row http-row-head">
        <span />
        <span>Key</span>
        <span>Value</span>
        {notes && <span>Description</span>}
        <span className="http-row-end">{bulkButton}</span>
      </div>
      {[...rows, null].map((r, i) => (
        <div key={i} className={`http-row${r && !r.on ? ' off' : ''}`}>
          <input
            type="checkbox"
            aria-label={`Use ${r?.key || 'this row'}`}
            checked={r?.on ?? false}
            disabled={!r}
            onChange={(e) => set(i, { on: e.target.checked })}
          />
          <input className="input" placeholder="Key" aria-label={`${label}: name ${i + 1}`} spellCheck={false} autoComplete="off" value={r?.key ?? ''} onChange={(e) => set(i, { key: e.target.value })} />
          <div className="http-row-value">
          {r?.file ? (
            <span className="http-file-name" title={r.file.name}>
              {r.file.name}
              {!r.file.data && ' (choose again)'}
              <button type="button" className="btn btn-icon btn-ghost" aria-label="Remove the file" onClick={() => set(i, { file: undefined })}>
                <CloseIcon size={9} />
              </button>
            </span>
          ) : (
            <input
              className="input"
              placeholder="Value"
              aria-label={`${label}: value ${i + 1}`}
              type={r?.secret ? 'password' : 'text'}
              spellCheck={false}
              autoComplete="off"
              value={r?.value ?? ''}
              onChange={(e) => set(i, { value: e.target.value })}
            />
          )}
          {files && (
            <label className="btn redis-tls-file" title="Send a file in this field">
              File…
              <input
                type="file"
                aria-label={`${label}: file ${i + 1}`}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  if (file.size > MAX_FILE) onProblem?.(`${file.name} is larger than 20 MB.`);
                  else void readHttpFile(file).then((f) => set(i, { file: f, value: '' }), () => onProblem?.(`${file.name} could not be read.`));
                }}
              />
            </label>
          )}
          </div>
          {notes && (
            <input className="input http-row-note" placeholder="Description" aria-label={`${label}: description ${i + 1}`} autoComplete="off" value={r?.note ?? ''} onChange={(e) => set(i, { note: e.target.value })} />
          )}
          <div className="http-row-end">
          {secrets && (
            <label className="http-secret" title="Shown as dots, and left out of exported files">
              <input type="checkbox" checked={Boolean(r?.secret)} disabled={!r} onChange={(e) => set(i, { secret: e.target.checked })} /> Secret
            </label>
          )}
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            aria-label={`Remove ${r?.key || 'row'}`}
            style={{ visibility: r ? 'visible' : 'hidden' }}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <CloseIcon size={10} />
          </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The values for the {names} in the address, which are written there and not here. */
export function HttpPathRows({ rows, onChange }: { rows: HttpRow[]; onChange: (rows: HttpRow[]) => void }) {
  const set = (i: number, patch: Partial<HttpRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="http-rows http-path-rows with-notes" role="group" aria-label="Path">
      <div className="http-row http-row-head">
        <span>In the path</span>
        <span>Value</span>
        <span>Description</span>
      </div>
      {rows.map((r, i) => (
        <div key={r.key} className="http-row">
          <span className="http-path-name" title={r.key}>{`{${r.key}}`}</span>
          <input className="input" placeholder="Needed" aria-label={`Path: ${r.key}`} spellCheck={false} autoComplete="off" value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
          <input className="input http-row-note" placeholder="Description" aria-label={`Path: description of ${r.key}`} autoComplete="off" value={r.note ?? ''} onChange={(e) => set(i, { note: e.target.value || undefined })} />
        </div>
      ))}
    </div>
  );
}
