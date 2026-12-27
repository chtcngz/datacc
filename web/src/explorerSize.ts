import { useSyncExternalStore } from 'react';

/** What a tree needs to show the names in it, several levels deep. */
const TREE_WIDTH = 230;

/** The sizes of an explorer in percent of a window: `usual` of it, but never too narrow to read. */
export function explorerSize(windowWidth: number, usual: number, least: number) {
  const needed = Math.min(40, Math.ceil((TREE_WIDTH / Math.max(1, windowWidth)) * 100));
  return { defaultSize: Math.max(usual, needed), minSize: Math.max(least, needed), maxSize: 45 };
}

const onResize = (changed: () => void) => {
  window.addEventListener('resize', changed);
  return () => window.removeEventListener('resize', changed);
};

export function useExplorerSize(usual: number, least: number) {
  return explorerSize(useSyncExternalStore(onResize, () => window.innerWidth), usual, least);
}
