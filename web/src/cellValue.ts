export function isNumericDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return (
    t === 'int2' ||
    t === 'int4' ||
    t === 'int8' ||
    t === 'oid' ||
    t === 'numeric' ||
    t === 'decimal' ||
    t === 'float4' ||
    t === 'float8' ||
    t === 'money' ||
    t.startsWith('int') ||
    t.startsWith('numeric') ||
    t.startsWith('float')
  );
}

export function isArrayDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return t.startsWith('_') || t.endsWith('[]') || t.includes('array');
}

export function isJSONDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return t === 'json' || t === 'jsonb';
}

export function isBoolDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return t === 'bool' || t === 'boolean';
}

export function formatCellPlainText(value: unknown): string {
  if (value === null) return 'NULL';
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Reads what was typed or pasted for a column. The server checks the rest. */
export function validateTypedValue(
  rawText: string,
  dataType: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (isJSONDataType(dataType)) {
    const trimmed = rawText.trim();
    try {
      JSON.parse(trimmed);
      // Keep raw trimmed JSON string so large integers never lose precision in JS float64.
      return { ok: true, value: trimmed };
    } catch {
      return { ok: false, error: 'Invalid JSON syntax.' };
    }
  }
  if (isArrayDataType(dataType)) {
    const trimmed = rawText.trim();
    if (trimmed.startsWith('{')) {
      return { ok: true, value: trimmed };
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { ok: false, error: 'Array must be JSON [...] or PostgreSQL {...}.' };
      }
      return { ok: true, value: parsed };
    } catch {
      return { ok: false, error: 'Invalid array syntax. Use [...] or {...}.' };
    }
  }
  if (isBoolDataType(dataType)) {
    const lower = rawText.trim().toLowerCase();
    if (lower === 'true' || lower === 't') return { ok: true, value: true };
    if (lower === 'false' || lower === 'f') return { ok: true, value: false };
    return { ok: false, error: 'Boolean must be true or false.' };
  }
  // Empty string "" stays "" (never converted to NULL). Numbers/numeric stay string for precision.
  return { ok: true, value: rawText };
}
