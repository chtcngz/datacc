import type { HttpFile, HttpRow } from '../httpRequest';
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
  onProblem?: (text: string) => void;
}

/** Names and values, with an empty row at the end to write the next one. */
export function HttpRows({ rows, onChange, label, files, secrets, onProblem }: HttpRowsProps) {
  const set = (i: number, patch: Partial<HttpRow>) =>
    onChange(i === rows.length ? [...rows, { on: true, key: '', value: '', ...patch }] : rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="http-rows" role="group" aria-label={label}>
      {[...rows, null].map((r, i) => (
        <div key={i} className={`http-row${r && !r.on ? ' off' : ''}`}>
          <input
            type="checkbox"
            aria-label={`Use ${r?.key || 'this row'}`}
            checked={r?.on ?? false}
            disabled={!r}
            onChange={(e) => set(i, { on: e.target.checked })}
          />
          <input className="input" placeholder="Name" aria-label={`${label}: name ${i + 1}`} spellCheck={false} autoComplete="off" value={r?.key ?? ''} onChange={(e) => set(i, { key: e.target.value })} />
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
      ))}
    </div>
  );
}
