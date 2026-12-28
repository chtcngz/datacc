import { useEffect, useRef, useSyncExternalStore } from 'react';
import { hostKeyQuestion, onHostKeyQuestion } from '../ssh';

/** Asks whether an SSH server that is new, or has another key than before, is the right one. */
export function HostKeyDialog() {
  const question = useSyncExternalStore(onHostKeyQuestion, hostKeyQuestion);
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!question) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      question.answer(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [question]);

  if (!question) return null;
  const { host, key, before } = question.key;
  const title = before ? 'The SSH server has another key' : 'Is this the right SSH server?';
  return (
    <div className="modal-backdrop" onClick={() => question.answer(false)}>
      <div className="modal-card" style={{ maxWidth: 520 }} role="alertdialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>{title}</span>
        </div>
        <div className="unsaved-body">
          {before ? (
            <>
              <div>
                <strong>{host}</strong> does not have the key it had before. Either it was set up anew, or someone is between
                you and the server and could read your login. Go on only if you know why the key changed.
              </div>
              <div className="ssh-key-label">Before</div>
              <pre>{before}</pre>
              <div className="ssh-key-label">Now</div>
              <pre>{key}</pre>
            </>
          ) : (
            <>
              <div>
                datacc does not know <strong>{host}</strong> yet. Nothing was sent to it so far. If you are not sure, compare
                its key with the one its administrator gives you.
              </div>
              <pre>{key}</pre>
            </>
          )}
        </div>
        <div className="modal-footer ssh-key-footer">
          <button ref={cancelRef} type="button" className="btn" onClick={() => question.answer(false)}>
            Cancel
          </button>
          <button type="button" className={before ? 'btn btn-danger' : 'btn btn-primary'} onClick={() => question.answer(true)}>
            {before ? 'Trust the new key' : 'Trust and connect'}
          </button>
        </div>
      </div>
    </div>
  );
}
