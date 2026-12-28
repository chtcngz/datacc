import { useRef, useState } from 'react';
import { changeSsh, hasSsh, keyFileProblem, NEW_SSH, noSsh, sshOf } from '../ssh';
import type { SshFields } from '../types';
import { PemField } from './PemField';

interface SshFormProps {
  value: SshFields;
  onChange: (patch: SshFields) => void;
}

/** An SSH server to go through. Its login stays in the server's memory, like the other passwords. */
export function SshForm({ value, onChange }: SshFormProps) {
  const [fileError, setFileError] = useState('');
  const before = useRef<SshFields | null>(null); // of a tunnel that was switched off
  const on = hasSsh(value);
  const change = (patch: SshFields) => onChange(changeSsh(value, patch));
  const asBefore = value.useCurrentSsh ? 'As before' : '';

  const toggle = (next: boolean) => {
    if (!next) before.current = { ...sshOf(value), ...value };
    onChange(next ? (before.current ?? NEW_SSH) : noSsh());
  };
  const choose = async (file: File) => {
    const text = file.size > 100_000 ? '' : await file.text();
    const problem = keyFileProblem(text);
    setFileError(problem && `${file.name}: ${problem}`);
    if (!problem) change({ sshKey: text });
  };
  const input = (field: 'sshHost' | 'sshUser' | 'sshPassword' | 'sshPassphrase', label: string, placeholder = '') => (
    <div className="form-field">
      <label htmlFor={field}>{label}</label>
      <input
        id={field}
        className="input"
        type={field === 'sshPassword' || field === 'sshPassphrase' ? 'password' : 'text'}
        value={value[field] ?? ''}
        placeholder={placeholder}
        onChange={(e) => change({ [field]: e.target.value })}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );

  return (
    <div className="ssh-form">
      <label className="system-toggle">
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
        <span>Connect through an SSH tunnel</span>
      </label>
      {on && (
        <div className="ssh-fields">
          <div className="form-row">
            {input('sshHost', 'SSH host', 'bastion.example.org')}
            <div className="form-field">
              <label htmlFor="sshPort">SSH port</label>
              <input
                id="sshPort"
                className="input"
                type="number"
                min={1}
                max={65535}
                placeholder="22"
                value={value.sshPort ?? ''}
                onChange={(e) => change({ sshPort: e.target.value ? Number(e.target.value) : undefined })}
              />
            </div>
          </div>
          <div className="form-row form-row-even">
            {input('sshUser', 'SSH user')}
            <div className="form-field">
              <label htmlFor="sshAuth">SSH login</label>
              <select
                id="sshAuth"
                className="input"
                value={value.sshAuth ?? 'password'}
                onChange={(e) => change({ sshAuth: e.target.value as SshFields['sshAuth'] })}
              >
                <option value="password">Password</option>
                <option value="key">Private key</option>
              </select>
            </div>
          </div>
          {value.sshAuth === 'key' ? (
            <>
              <PemField
                id="sshKey"
                label="Private key"
                placeholder={asBefore || 'The text of a file such as ~/.ssh/id_ed25519'}
                value={value.sshKey ?? ''}
                accept="*/*"
                onChange={(text) => change({ sshKey: text })}
                onFile={(file) => void choose(file)}
              />
              {input('sshPassphrase', 'Passphrase of the key', asBefore || 'Only if it has one')}
            </>
          ) : (
            input('sshPassword', 'SSH password', asBefore)
          )}
          {fileError && <div className="form-error">{fileError}</div>}
          <p className="ssh-note">
            The connection is made from the SSH server: there, <code>127.0.0.1</code> is that server itself.
          </p>
        </div>
      )}
    </div>
  );
}
