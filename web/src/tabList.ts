interface ListedTab {
  id: string;
  pinned?: boolean;
}

export type CloseScope = 'others' | 'right' | 'all';

/** The tabs that "Close Others", "Close to the Right" or "Close All" closes: never a pinned one. */
export function tabsToClose(tabs: ListedTab[], from: string, scope: CloseScope): string[] {
  const at = tabs.findIndex((t) => t.id === from);
  return tabs
    .filter((t, i) => !t.pinned && (scope === 'all' || (scope === 'others' ? t.id !== from : i > at)))
    .map((t) => t.id);
}

/** Pins or unpins a tab. Pinned tabs stand first, in the order they were pinned. */
export function pinTab<T extends ListedTab>(tabs: T[], id: string, pinned: boolean): T[] {
  const next = tabs.map((t) => (t.id === id ? { ...t, pinned } : t));
  const moved = next.filter((t) => t.id === id);
  const rest = next.filter((t) => t.id !== id);
  return [...rest.filter((t) => t.pinned), ...moved, ...rest.filter((t) => !t.pinned)];
}

/** The tab to show once some are closed: the nearest open one to the left, else to the right. */
export function tabAfterClosing(tabs: ListedTab[], active: string, closed: ReadonlySet<string>): string | null {
  if (!closed.has(active)) return active;
  const at = tabs.findIndex((t) => t.id === active);
  const left = tabs.slice(0, Math.max(0, at)).filter((t) => !closed.has(t.id));
  return (left.at(-1) ?? tabs.slice(at + 1).find((t) => !closed.has(t.id)))?.id ?? null;
}
