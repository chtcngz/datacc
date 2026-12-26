import { useState, type FormEvent } from 'react';
import type { ThemeMode } from '../types';
import { DataccLogoIcon, EyeIcon, EyeOffIcon, LockIcon, MoonIcon, SunIcon } from './Icons';

interface TokenScreenProps {
  initialError?: string;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
  onSubmit: (token: string) => Promise<void>;
}

export function TokenScreen({ initialError, theme = 'dark', onToggleTheme, onSubmit }: TokenScreenProps) {
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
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
      {onToggleTheme && (
        <button
          type="button"
          className="btn btn-icon gate-theme-btn"
          onClick={onToggleTheme}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          aria-label="Toggle theme"
        >
          {theme === 'dark' ? <SunIcon size={14} /> : <MoonIcon size={14} />}
        </button>
      )}
      <form className="gate-card gate-card-token" onSubmit={handleSubmit}>
        <div className="gate-header">
          <DataccLogoIcon size={28} />
          <div>
            <h1 className="gate-title">Unlock datacc</h1>
            <span className="gate-trust-pill">
              <LockIcon size={10} />
              <span>Zero-Cookie · In-Memory Only</span>
            </span>
          </div>
        </div>
        <p className="gate-subtitle">
          Enter your access token. It is kept in memory only and never stored in cookies or browser storage.
        </p>

        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="datacc-token">Access Token</label>
            <div className="input-with-action">
              <input
                id="datacc-token"
                className="input"
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="X-Auth-Token"
                autoFocus
                autoComplete="off"
              />
              <button
                type="button"
                className="input-action-btn"
                onClick={() => setShowToken((v) => !v)}
                aria-label={showToken ? 'Hide token' : 'Show token'}
                title={showToken ? 'Hide token' : 'Show token'}
              >
                {showToken ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
              </button>
            </div>
          </div>

          {error && <div className="form-error" role="alert">{error}</div>}

          <button className="btn btn-primary gate-submit-btn" type="submit" disabled={submitting}>
            {submitting ? 'Verifying…' : 'Unlock Workspace'}
          </button>
        </div>
      </form>
    </div>
  );
}
