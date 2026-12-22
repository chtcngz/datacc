import { useState } from 'react';
import { DEFAULT_LIMITS, LIMIT_FIELDS, LIVE_LIMITS, parseLimit } from '../limits';
import type { ConnectionLimits } from '../types';

interface LimitFieldsProps {
  limits: ConnectionLimits | undefined;
  onChange: (limits: ConnectionLimits) => void;
}

/** How much of the server a data source may take. */
export function LimitFields({ limits = DEFAULT_LIMITS, onChange }: LimitFieldsProps) {
  // What is typed, where it is not a valid value (yet).
  const [invalid, setInvalid] = useState<Partial<Record<keyof ConnectionLimits, string>>>({});

  return (
    <div className="ds-form-grid ds-limits">
      <span className="ds-label">Live database:</span>
      <label className="ds-limit-row">
        <input
          type="checkbox"
          checked={limits.live}
          onChange={(e) => {
            setInvalid({});
            onChange(e.target.checked ? LIVE_LIMITS : DEFAULT_LIMITS);
          }}
        />
        <span className="ds-field-hint">
          Others depend on it: read-only, tighter limits, and heavy statements ask first
        </span>
      </label>
      <span className="ds-label">Read only:</span>
      <label className="ds-limit-row">
        <input
          type="checkbox"
          checked={limits.readOnly}
          onChange={(e) => onChange({ ...limits, readOnly: e.target.checked })}
        />
        <span className="ds-field-hint">No changes to data or tables</span>
      </label>
      <span className="ds-label">Give way:</span>
      <label className="ds-limit-row">
        <input
          type="checkbox"
          checked={limits.giveWay}
          onChange={(e) => onChange({ ...limits, giveWay: e.target.checked })}
        />
        <span className="ds-field-hint">Stop what makes the work of others pile up, and pause between short queries</span>
      </label>
      {LIMIT_FIELDS.map((field) => (
        <div key={field.key} style={{ display: 'contents' }}>
          <label className="ds-label" htmlFor={`ds-limit-${field.key}`}>
            {field.label}
          </label>
          <div className="ds-limit-row">
            <input
              id={`ds-limit-${field.key}`}
              type="text"
              inputMode="numeric"
              className={`ds-input ds-port-input${invalid[field.key] !== undefined ? ' invalid' : ''}`}
              aria-invalid={invalid[field.key] !== undefined}
              title={`${field.min} to ${field.max}`}
              value={invalid[field.key] ?? String(limits[field.key])}
              onChange={(e) => {
                const n = parseLimit(field, e.target.value);
                setInvalid((prev) => ({ ...prev, [field.key]: n === null ? e.target.value : undefined }));
                if (n !== null) onChange({ ...limits, [field.key]: n });
              }}
              onBlur={() => setInvalid((prev) => ({ ...prev, [field.key]: undefined }))}
            />
            <span className="ds-limit-unit">{field.unit}</span>
            <span className="ds-field-hint">{field.hint}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
