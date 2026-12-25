import { useState } from 'react';
import { fieldsFromFile } from '../redisTls';
import type { KafkaFields, KafkaSession } from '../types';
import { PemField } from './PemField';

interface KafkaFormProps {
  value: KafkaFields;
  /** The connection that is open now, whose passwords and certificates can stay. */
  session: KafkaSession | null;
  onChange: (patch: Partial<KafkaFields>) => void;
}

/** How to connect to a Kafka. Passwords and certificates stay in the server's memory. */
export function KafkaForm({ value, session, onChange }: KafkaFormProps) {
  const [fileError, setFileError] = useState('');
  const kept = value.keep && Boolean(session?.connected) && session?.brokers === value.brokers.trim();
  const keptRegistry = kept && Boolean(session?.registry) && session?.registry === value.registry.trim();

  const choose = async (field: 'ca' | 'cert' | 'key' | 'registryCa', file: File) => {
    const kind = field === 'key' ? 'tlsKey' : field === 'cert' ? 'tlsCert' : 'tlsCa';
    const read = file.size > 1_000_000 ? 'This file is too large for a certificate.' : fieldsFromFile(kind, await file.text());
    setFileError(typeof read === 'string' ? `${file.name}: ${read}` : '');
    if (typeof read === 'string') return;
    if (field === 'registryCa') onChange({ registryCa: read.tlsCa });
    else if (field === 'ca') onChange({ ca: read.tlsCa });
    else onChange({ ...(read.tlsCert ? { cert: read.tlsCert } : {}), ...(read.tlsKey ? { key: read.tlsKey } : {}) });
  };
  const pem = (field: 'ca' | 'cert' | 'key' | 'registryCa', label: string, empty: string, before: boolean) => (
    <PemField
      id={`kafka-${field}`}
      label={label}
      placeholder={before ? 'As before' : `${empty} (PEM)`}
      value={value[field]}
      onChange={(text) => onChange({ [field]: text })}
      onFile={(file) => void choose(field, file)}
    />
  );
  const input = (field: 'brokers' | 'username' | 'password' | 'registry' | 'registryUser' | 'registryPassword', label: string, placeholder = '') => (
    <div className="form-field">
      <label htmlFor={`kafka-${field}`}>{label}</label>
      <input
        id={`kafka-${field}`}
        className="input"
        type={/password/i.test(field) ? 'password' : 'text'}
        value={value[field]}
        placeholder={placeholder}
        onChange={(e) => onChange({ [field]: e.target.value })}
        autoFocus={field === 'brokers'}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );

  return (
    <>
      {input('brokers', 'Brokers', 'broker.example.org:9092, …')}

      <div className="form-row form-row-even">
        <div className="form-field">
          <label htmlFor="kafka-security">Encryption</label>
          <select
            id="kafka-security"
            className="input"
            value={value.security}
            onChange={(e) => onChange({ security: e.target.value as KafkaFields['security'] })}
          >
            <option value="plain">Plaintext</option>
            <option value="tls">TLS</option>
            <option value="mtls">mTLS (client certificate)</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="kafka-mechanism">Login</label>
          <select
            id="kafka-mechanism"
            className="input"
            value={value.mechanism}
            onChange={(e) => onChange({ mechanism: e.target.value })}
          >
            <option value="">None</option>
            <option value="PLAIN">SASL PLAIN</option>
            <option value="SCRAM-SHA-256">SCRAM-SHA-256</option>
            <option value="SCRAM-SHA-512">SCRAM-SHA-512</option>
          </select>
        </div>
      </div>

      {value.security !== 'plain' && pem('ca', 'CA certificate', "Empty: the system's CAs", kept && Boolean(session?.customCa))}
      {value.security === 'mtls' && pem('cert', 'Client certificate', 'Required', kept && Boolean(session?.clientCert))}
      {value.security === 'mtls' && pem('key', 'Client private key', 'Without a passphrase', kept && Boolean(session?.clientCert))}
      {value.security === 'plain' && value.mechanism && (
        <p className="form-hint">Without TLS, the password and the messages travel unencrypted.</p>
      )}

      {value.mechanism && (
        <div className="form-row form-row-even">
          {input('username', 'User')}
          {input('password', 'Password', kept && session?.mechanism && session.username === value.username.trim() ? 'As before' : '')}
        </div>
      )}

      {input('registry', 'Schema Registry (optional)', 'https://registry.example.org:8081')}
      {value.registry.trim() && (
        <>
          <div className="form-row form-row-even">
            {input('registryUser', 'Registry user', 'None')}
            {input(
              'registryPassword',
              'Registry password',
              keptRegistry && session?.registryUser && session.registryUser === value.registryUser.trim() ? 'As before' : '',
            )}
          </div>
          {/^https:/i.test(value.registry.trim()) &&
            pem('registryCa', 'Registry CA certificate', keptRegistry ? 'Empty: as before' : "Empty: the system's CAs", false)}
        </>
      )}

      <label className="system-toggle">
        <input type="checkbox" checked={value.manage} onChange={(e) => onChange({ manage: e.target.checked })} />
        <span>Allow changes: topics, messages, offsets and ACLs. Off, Kafka is only read.</span>
      </label>
      {session?.connected && (
        <label className="system-toggle">
          <input type="checkbox" checked={value.keep} onChange={(e) => onChange({ keep: e.target.checked })} />
          <span>Keep the earlier passwords and certificates where a field is empty</span>
        </label>
      )}
      {fileError && <div className="form-error">{fileError}</div>}
    </>
  );
}
