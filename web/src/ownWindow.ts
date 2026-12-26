import type { ThemeMode } from './types';

declare global {
  interface Window {
    /** Set by datacc's own window (cmd/app). Tells it whether the page is asking its user, stays, or lets go. */
    dataccClose?: (answer: 'asking' | 'stay' | 'close') => Promise<void>;
    /** Set by datacc's own window: the color of its title bar. */
    dataccTheme?: (dark: boolean) => Promise<void>;
    /** Called by datacc's own window when it is to close. */
    dataccClosing?: () => void;
  }
}

export const inOwnWindow = (): boolean => typeof window.dataccClose === 'function';

export function tellTheme(theme: ThemeMode): void {
  void window.dataccTheme?.(theme === 'dark');
}

/** Has the window's close button ask `mayLeave` first. */
export function onWindowClosing(mayLeave: () => Promise<boolean>): () => void {
  window.dataccClosing = () => {
    void window.dataccClose?.('asking');
    void mayLeave().then((yes) => window.dataccClose?.(yes ? 'close' : 'stay'));
  };
  return () => {
    delete window.dataccClosing;
  };
}
