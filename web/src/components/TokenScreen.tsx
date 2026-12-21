import { useState, type FormEvent } from 'react';
import { DataccLogoIcon } from './Icons';

interface TokenScreenProps {
  initialError?: string;
  onSubmit: (token: string) => Promise<void>;
}

export function TokenScreen({ initialError, onSubmit }: TokenScreenProps) {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(initialError ?? '');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setError('Access token is required.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await onSubmit(trimmed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid token.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="gate-screen">
      <form className="gate-card" onSubmit={handleSubmit}>
        <div className="gate-header">
          <DataccLogoIcon size={24} />
          <h1 className="gate-title">Authentication Required</h1>
        </div>
        <p className="gate-subtitle">
          Enter your access token. It is kept in memory only and never stored in cookies or browser storage.
        </p>

        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="datacc-token">Access Token</label>
            <input
              id="datacc-token"
              className="input"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="X-Auth-Token"
              autoFocus
              autoComplete="off"
            />
          </div>

          {error && <div className="form-error">{error}</div>}

          <button className="btn btn-primary" style={{ height: 32 }} type="submit" disabled={submitting}>
            {submitting ? 'Verifying…' : 'Unlock'}
          </button>
        </div>
      </form>
    </div>
  );
}
