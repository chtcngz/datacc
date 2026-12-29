import type { ThemeMode } from './types';

/** The dark palettes beside theme.css's own (palettes.css, public/panels/palettes.css). */
export const PALETTES = ['iskele', 'yosun', 'aksam-sisi', 'derin-su', 'dalgakiran'] as const;

const LOOK_KEYS = ['theme', 'palette', 'bg', 'panel', 'border', 'text', 'muted', 'accent', 'code'];

const read = (hash: string) => new URLSearchParams(hash.replace(/^#/, ''));

/** The palette named after "#"; '' is theme.css's own, and any unknown name too. */
export function paletteOf(hash: string): string {
  const name = read(hash).get('palette') ?? '';
  return (PALETTES as readonly string[]).includes(name) ? name : '';
}

/** The part after "#" with the look of another one in place of its own; all else in it stays. */
export function withLook(hash: string, look: string): string {
  const out = read(hash);
  const given = read(look);
  for (const key of LOOK_KEYS) {
    const value = given.get(key);
    if (value) out.set(key, value);
    else out.delete(key);
  }
  return `#${out}`;
}

/** The code editors' text size named after "#", px; 0 (theme.css's own) without one or with a size no one reads. */
export function codeSizeOf(hash: string): number {
  const size = Number(read(hash).get('code'));
  return size >= 6 && size <= 40 ? size : 0;
}

export function applyLook(hash: string): void {
  const root = document.documentElement;
  root.dataset.palette = paletteOf(hash);
  const size = codeSizeOf(hash);
  if (size) root.style.setProperty('--code-size', `${size}px`);
  else root.style.removeProperty('--code-size');
}

/** Rıhtım changed its theme while datacc is open in it (SPEC 5.12). Returns what ends the listening. */
export function onLook(changed: (theme: ThemeMode) => void): () => void {
  if (window.parent === window) return () => {};
  const heard = (event: MessageEvent) => {
    const msg = event.data as { type?: unknown; look?: unknown } | null;
    if (event.source !== window.parent || msg?.type !== 'look' || typeof msg.look !== 'string') return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search + withLook(window.location.hash, msg.look));
    applyLook(window.location.hash);
    changed(read(window.location.hash).get('theme') === 'light' ? 'light' : 'dark');
  };
  window.addEventListener('message', heard);
  return () => window.removeEventListener('message', heard);
}
