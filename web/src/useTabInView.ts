import { useEffect, useRef } from 'react';

/** For a row of tabs that scrolls: brings the selected one into view when another is selected or their number changes. */
export function useTabInView(selected: string | number | null, count: number) {
  const row = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    row.current
      ?.querySelector(':scope > [aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, count]);
  return row;
}
