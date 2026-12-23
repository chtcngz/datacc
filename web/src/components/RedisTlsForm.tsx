import { useState } from 'react';
import { fieldsFromFile } from '../redisTls';
import type { RedisTlsFields } from '../types';

const PEM_FIELDS = [
  { key: 'tlsCa', label: 'CA certificate', empty: "Empty: the system's CAs" },
  { key: 'tlsCert', label: 'Client certificate', empty: 'Only if the server asks for one' },
  { key: 'tlsKey', label: 'Client private key', empty: 'Without a passphrase' },
] as const;

interface RedisTlsFormProps {
  value: RedisTlsFields;
  onChange: (patch: RedisTlsFields) => void;
}

/** The certificates of a TLS connection. Like passwords, they stay in memory. */
export function RedisTlsForm({ value, onChange }: RedisTlsFormProps) {
  const [fileError, setFileError] = useState('');

  const choose = async (field: (typeof PEM_FIELDS)[number]['key'], file: File) => {
    const fields = file.size > 1_000_000 ? 'This file is too large for a certificate.' : fieldsFromFile(field, await file.text());
    setFileError(typeof fields === 'string' ? `${file.name}: ${fields}` : '');
    if (typeof fields !== 'string') onChange(fields);
  };

  return (
    <div className="redis-tls-form">
      {value.useCurrentTls && (
        <div className="redis-tls-kept">
          <span>Empty fields use the certificates of the earlier connection.</span>
          <button type="button" className="btn" onClick={() => onChange({ useCurrentTls: false })}>
            Forget them
          </button>
        </div>
      )}
      {PEM_FIELDS.map((f) => (
        <div key={f.key} className="redis-tls-field">
          <div className="redis-tls-label">
            <label htmlFor={`redis-${f.key}`}>{f.label}</label>
            <label className="btn redis-tls-file">
              Choose file…
              <input
                type="file"
                accept=".pem,.crt,.cer,.key,.txt"
                aria-label={`${f.label} file`}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void choose(f.key, file);
                }}
              />
            </label>
          </div>
          <textarea
            id={`redis-${f.key}`}
            className="input"
            rows={2}
            spellCheck={false}
            autoComplete="off"
            placeholder={value.useCurrentTls ? 'As before' : `${f.empty} (PEM)`}
            value={value[f.key] ?? ''}
            onChange={(e) => onChange({ [f.key]: e.target.value })}
          />
        </div>
      ))}
      <div className="redis-tls-field">
        <div className="redis-tls-label">
          <label htmlFor="redis-tlsServerName">Server name</label>
        </div>
        <input
          id="redis-tlsServerName"
          className="input"
          type="text"
          autoComplete="off"
          placeholder="Only if the certificate is for another name than the host"
          value={value.tlsServerName ?? ''}
          onChange={(e) => onChange({ tlsServerName: e.target.value })}
        />
      </div>
      {fileError && <div className="form-error">{fileError}</div>}
    </div>
  );
}
