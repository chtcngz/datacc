import { useState } from 'react';
import { fieldsFromFile } from '../redisTls';
import type { RedisTlsFields } from '../types';
import { PemField } from './PemField';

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
        <PemField
          key={f.key}
          id={`redis-${f.key}`}
          label={f.label}
          placeholder={value.useCurrentTls ? 'As before' : `${f.empty} (PEM)`}
          value={value[f.key] ?? ''}
          onChange={(text) => onChange({ [f.key]: text })}
          onFile={(file) => void choose(f.key, file)}
        />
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
