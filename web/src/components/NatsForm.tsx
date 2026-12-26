import { useEffect, useState } from 'react';
import { askFoundCreds, readCreds, useFoundCreds } from '../natsCreds';
import { forgetEndpoint, useEndpoints } from '../natsEndpoints';
import { useKept } from '../kept';
import { changeNats, EMPTY_NATS, endpointName, natsKept } from '../natsForm';
import { fieldsFromFile } from '../redisTls';
import type { NatsFields, NatsSession } from '../types';
import { CloseIcon } from './Icons';
import { PemField } from './PemField';

interface NatsFormProps {
  value: NatsFields;
  /** The connection before, whose login and certificates can stay. */
  session: NatsSession | null;
  onChange: (next: NatsFields) => void;
}

/** How to connect to a NATS. The login and the certificates stay in the server's memory. */
export function NatsForm({ value, session, onChange }: NatsFormProps) {
  const endpoints = useEndpoints();
  const saved = useKept();
  const found = useFoundCreds();
  useEffect(() => {
    if (value.login === 'creds') askFoundCreds();
  }, [value.login]);
  const [fileError, setFileError] = useState('');
  const kept = natsKept(value, session);
  const change = (patch: Partial<NatsFields>) => onChange(changeNats(value, patch));

  const choose = async (field: 'ca' | 'cert' | 'key' | 'creds', file: File) => {
    const text = file.size > 1_000_000 ? null : await file.text();
    if (field === 'creds') {
      setFileError(text === null ? `${file.name}: This file is too large for a login.` : '');
      if (text !== null) change({ creds: text });
      return;
    }
    const kind = field === 'key' ? 'tlsKey' : field === 'cert' ? 'tlsCert' : 'tlsCa';
    const read = text === null ? 'This file is too large for a certificate.' : fieldsFromFile(kind, text);
    setFileError(typeof read === 'string' ? `${file.name}: ${read}` : '');
    if (typeof read === 'string') return;
    if (field === 'ca') change({ ca: read.tlsCa });
    else change({ ...(read.tlsCert ? { cert: read.tlsCert } : {}), ...(read.tlsKey ? { key: read.tlsKey } : {}) });
  };
  const pem = (field: 'ca' | 'cert' | 'key' | 'creds', label: string, empty: string, before: boolean, accept?: string) => (
    <PemField
      id={`nats-${field}`}
      label={label}
      placeholder={before ? 'As before' : empty}
      value={value[field]}
      accept={accept}
      onChange={(text) => change({ [field]: text })}
      onFile={(file) => void choose(field, file)}
    />
  );
  const input = (field: 'host' | 'port' | 'domain' | 'user' | 'password' | 'token', label: string, placeholder = '') => (
    <div className="form-field">
      <label htmlFor={`nats-${field}`}>{label}</label>
      <input
        id={`nats-${field}`}
        className="input"
        type={field === 'password' || field === 'token' ? 'password' : field === 'port' ? 'number' : 'text'}
        value={value[field]}
        placeholder={placeholder}
        onChange={(e) => change({ [field]: e.target.value })}
        autoFocus={field === 'host'}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );

  return (
    <>
      {endpoints.length > 0 && !saved.on && (
        <div className="form-field">
          <label>Connected to before</label>
          <div className="endpoint-list">
            {endpoints.map((e) => (
              <span key={`${endpointName(e)} ${e.first}`} className="endpoint">
                <button
                  type="button"
                  className="btn"
                  title={endpointName(e)}
                  onClick={() => onChange({ ...EMPTY_NATS, ...e, port: String(e.port) })}
                >
                  {endpointName(e)}
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost btn-remove"
                  title="Forget"
                  aria-label={`Forget ${endpointName(e)}`}
                  onClick={() => forgetEndpoint(e)}
                >
                  <CloseIcon size={10} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="form-row">
        {input('host', 'Host', 'nats.example.org')}
        {input('port', 'Port')}
      </div>
      {input('domain', 'JetStream domain (optional)')}
      <div className="form-field">
        <label htmlFor="nats-login">Login</label>
        <select
          id="nats-login"
          className="input"
          value={value.login}
          onChange={(e) => change({ login: e.target.value as NatsFields['login'], password: '', token: '', creds: '' })}
        >
          <option value="">None</option>
          <option value="user">User and password</option>
          <option value="token">Token</option>
          <option value="creds">Credentials file (.creds)</option>
        </select>
      </div>
      {value.login === 'user' && (
        <div className="form-row form-row-even">
          {input('user', 'User')}
          {input('password', 'Password', kept.login ? 'As before' : '')}
        </div>
      )}
      {value.login === 'token' && input('token', 'Token', kept.login ? 'As before' : '')}
      {value.login === 'creds' && found.length > 0 && (
        <div className="form-field">
          <label>Found in the workspace</label>
          <div className="endpoint-list">
            {found.map((f) => (
              <button
                key={f.id}
                type="button"
                className="btn"
                title={f.user ? `User ${f.user}` : f.name}
                onClick={() =>
                  void readCreds(f.id).then((text) => {
                    setFileError(text ? '' : `${f.name} could not be read.`);
                    if (text) change({ creds: text });
                  })
                }
              >
                {f.name}
                {(f.system || f.expired) && ` (${[f.system && 'system account', f.expired && 'expired'].filter(Boolean).join(', ')})`}
              </button>
            ))}
          </div>
        </div>
      )}
      {value.login === 'creds' && pem('creds', 'Content of the .creds file', 'User JWT and NKEY seed', kept.login, '.creds,.txt')}

      <label className="system-toggle">
        <input type="checkbox" checked={value.tls} onChange={(e) => change({ tls: e.target.checked, first: false })} />
        <span>Use TLS</span>
      </label>
      {value.tls ? (
        <>
          <label className="system-toggle">
            <input type="checkbox" checked={value.first} onChange={(e) => change({ first: e.target.checked })} />
            <span>TLS handshake first</span>
          </label>
          {pem('ca', 'CA certificate', "Empty: the system's CAs (PEM)", kept.ca)}
          {pem('cert', 'Client certificate (optional)', 'PEM', kept.cert)}
          {pem('key', 'Client private key (optional)', 'Without a passphrase (PEM)', kept.cert)}
        </>
      ) : (
        value.login && <p className="form-hint">Without TLS, the login and the messages travel unencrypted.</p>
      )}

      <label className="system-toggle">
        <input type="checkbox" checked={value.write} onChange={(e) => change({ write: e.target.checked })} />
        <span>Allow changes: messages, streams, consumers, keys and objects. Off, NATS is only read.</span>
      </label>
      {session?.host && (
        <label className="system-toggle">
          <input type="checkbox" checked={value.keep} onChange={(e) => change({ keep: e.target.checked })} />
          <span>Keep the earlier login and certificates where a field is empty</span>
        </label>
      )}
      {fileError && <div className="form-error">{fileError}</div>}
    </>
  );
}
