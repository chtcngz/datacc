import { useState } from 'react';
import { DEFAULT_LIMITS, LIMIT_FIELDS, parseLimit } from '../limits';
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
