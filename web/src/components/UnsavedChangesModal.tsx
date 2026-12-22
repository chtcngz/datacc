import { useEffect, useRef } from 'react';

export interface UnsavedChangesPrompt {
  title?: string;
  lines: string[];
  /** SQL the question is about. */
  sql?: string;
  /** Label and action that keep the work; absent where it cannot be kept. */
  saveLabel?: string;
  onSave?: () => void;
  discardLabel: string;
  onDiscard: () => void;
}

export function UnsavedChangesModal({
  prompt,
  onCancel,
}: {
  prompt: UnsavedChangesPrompt;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onCancel();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="modal-card"
        style={{ maxWidth: 460 }}
        onClick={(e) => e.stopPropagation()}
        role="alertdialog"
        aria-modal="true"
        aria-label={prompt.title ?? 'Unsaved changes'}
      >
        <div className="modal-header">
          <span>{prompt.title ?? 'Unsaved changes'}</span>
        </div>
        <div className="unsaved-body">
          {prompt.lines.map((line) => (
            <div key={line}>{line}</div>
          ))}
          {prompt.sql && <pre>{prompt.sql}</pre>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-danger" onClick={prompt.onDiscard}>
            {prompt.discardLabel}
          </button>
          <div style={{ display: 'flex', gap: 6 }}>
            <button ref={cancelRef} type="button" className="btn" onClick={onCancel}>
              Cancel
            </button>
            {prompt.onSave && (
              <button type="button" className="btn btn-execute" onClick={prompt.onSave}>
                {prompt.saveLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
