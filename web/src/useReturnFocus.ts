import { useEffect, useRef } from 'react';

/** Gives the focus back to where it was before a popup opened, unless something else took it. */
export function useReturnFocus(): void {
  const before = useRef(document.activeElement);
  useEffect(
    () => () => {
      window.setTimeout(() => {
        const el = before.current;
        if (document.activeElement === document.body && el instanceof HTMLElement && el.isConnected) el.focus();
      });
    },
    [],
  );
}
