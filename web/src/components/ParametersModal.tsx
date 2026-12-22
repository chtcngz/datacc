import { useEffect, useState } from 'react';
import type { ParamMode, ParamValue, QueryParam } from '../queryParams';
import { useReturnFocus } from '../useReturnFocus';

/** Asks for the values of a query's parameters before it runs. */
export function ParametersModal({
  params,
  initial,
  onRun,
  onClose,
}: {
  params: QueryParam[];
  /** The values given last time, by token. */
  initial: Record<string, ParamValue>;
  onRun: (values: Record<string, ParamValue>) => void;
  onClose: () => void;
}) {
  useReturnFocus();
  const [values, setValues] = useState<Record<string, ParamValue>>(() =>
    Object.fromEntries(
      params.map(({ token }) => [
        token,
        initial[token] ?? { mode: token.startsWith('${') ? 'sql' : 'value', text: '' },
      ]),
    ),
  );
  const set = (token: string, patch: Partial<ParamValue>) =>
    setValues((v) => ({ ...v, [token]: { ...v[token], ...patch } }));
  // Nothing in the place of an expression is a syntax error; an empty text is a value.
  const incomplete = params.some(({ token }) => values[token].mode === 'sql' && !values[token].text.trim());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop">
      <form
        className="modal-card"
        style={{ maxWidth: 520 }}
        role="dialog"
        aria-modal="true"
        aria-label="Parameters"
        onSubmit={(e) => {
          e.preventDefault();
          if (!incomplete) onRun(values);
        }}
      >
        <div className="modal-header">
          <span>Parameters</span>
        </div>
        <div className="structure-body">
          {params.map(({ token }, i) => (
            <label key={token} className="param-row">
              <code>{token}</code>
              <input
                className="input"
                autoFocus={i === 0}
                value={values[token].mode === 'null' ? '' : values[token].text}
                placeholder={values[token].mode === 'null' ? 'NULL' : ''}
                disabled={values[token].mode === 'null'}
                onChange={(e) => set(token, { text: e.target.value })}
              />
              <select
                className="limit-select"
                aria-label={`How ${token} is written`}
                value={values[token].mode}
                onChange={(e) => set(token, { mode: e.target.value as ParamMode })}
              >
                <option value="value">Value</option>
                <option value="sql">SQL</option>
                <option value="null">NULL</option>
              </select>
            </label>
          ))}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-execute" disabled={incomplete}>
            Execute
          </button>
        </div>
      </form>
    </div>
  );
}
