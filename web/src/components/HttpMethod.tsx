import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { METHODS } from '../httpRequest';
import { CheckIcon, ChevronDownIcon } from './Icons';

const OTHER = 'Another method…';

/** The method of a request: a list that always shows every method, and a field for one that is not in it. */
export function HttpMethod({ value, onChange }: { value: string; onChange: (method: string) => void }) {
  const [open, setOpen] = useState<{ left: number; top: number } | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const method = value.trim().toUpperCase() || 'GET';
  const known: string[] = (METHODS as readonly string[]).includes(method) ? [...METHODS] : [...METHODS, method];

  const close = (focus: boolean) => {
    setOpen(null);
    if (focus) button.current?.focus();
  };
  const show = () => {
    const at = button.current!.getBoundingClientRect();
    setOpen({ left: at.left, top: at.bottom + 5 });
  };
  const items = () => [...(list.current?.querySelectorAll<HTMLElement>('[role=option]') ?? [])];

  useLayoutEffect(() => {
    if (open) (items().find((i) => i.getAttribute('aria-selected') === 'true') ?? items()[0])?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(null);
    };
    const gone = () => setOpen(null);
    document.addEventListener('mousedown', away);
    window.addEventListener('resize', gone);
    window.addEventListener('blur', gone);
    return () => {
      document.removeEventListener('mousedown', away);
      window.removeEventListener('resize', gone);
      window.removeEventListener('blur', gone);
    };
  }, [open]);

  const done = (keep: boolean) => {
    const typed = writing?.trim().toUpperCase();
    setWriting(null);
    if (keep && typed) onChange(typed);
  };
  if (writing !== null) {
    return (
      <input
        className="input http-method"
        aria-label="Method"
        placeholder="PROPFIND"
        autoFocus
        spellCheck={false}
        value={writing}
        onChange={(e) => setWriting(e.target.value)}
        onBlur={() => done(true)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          e.preventDefault();
          done(e.key === 'Enter');
        }}
      />
    );
  }
  const pick = (m: string) => {
    if (m === OTHER) {
      setOpen(null);
      setWriting('');
      return;
    }
    onChange(m);
    close(true);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`http-method-button m-${method.toLowerCase()}`}
        aria-label={`Method: ${method}`}
        aria-haspopup="listbox"
        aria-expanded={Boolean(open)}
        onClick={() => (open ? setOpen(null) : show())}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          show();
        }}
      >
        <span>{method}</span>
        <ChevronDownIcon size={12} />
      </button>
      {open && (
        <div
          ref={list}
          className="http-method-list"
          role="listbox"
          aria-label="Methods"
          style={open}
          onKeyDown={(e) => {
            const all = items();
            const at = all.indexOf(document.activeElement as HTMLElement);
            const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
            if (to !== undefined) all[(to + all.length) % all.length]?.focus();
            else if (e.key === 'Escape' || e.key === 'Tab') close(true);
            else if (e.key.length === 1 && /[a-z]/i.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
              // The next one with this letter: P goes from POST to PUT to PATCH.
              [...all.slice(at + 1), ...all.slice(0, at + 1)].find((i) => i.textContent!.startsWith(e.key.toUpperCase()))?.focus();
            } else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {[...known, OTHER].map((m) => (
            <button
              key={m}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={m === method}
              className={m === OTHER ? 'other' : `m-${m.toLowerCase()}`}
              onClick={() => pick(m)}
            >
              {m}
              {m === method && <CheckIcon size={13} />}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
