interface PemFieldProps {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  accept?: string;
  onChange: (text: string) => void;
  onFile: (file: File) => void;
}

/** A certificate or a key: pasted, or read from a file. */
export function PemField({ id, label, placeholder, value, accept = '.pem,.crt,.cer,.key,.txt', onChange, onFile }: PemFieldProps) {
  return (
    <div className="redis-tls-field">
      <div className="redis-tls-label">
        <label htmlFor={id}>{label}</label>
        <label className="btn redis-tls-file">
          Choose file…
          <input
            type="file"
            accept={accept}
            aria-label={`${label} file`}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onFile(file);
            }}
          />
        </label>
      </div>
      <textarea
        id={id}
        className="input"
        rows={2}
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
