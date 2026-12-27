import type { ThemeMode } from './types';

/**
 * The part after "#" for a panel's page: its language, size, theme and colors. Rıhtım gives datacc its own
 * there, which hold as long as the theme is the one they are of.
 */
export function panelHash(ownHash: string, theme: ThemeMode): string {
  const given = new URLSearchParams(ownHash.replace(/^#/, ''));
  const out = new URLSearchParams({ theme });
  for (const key of ['lang', 'fs']) {
    const value = given.get(key);
    if (value) out.set(key, value);
  }
  if (given.get('theme') === theme) {
    for (const key of ['palette', 'bg', 'panel', 'border', 'text', 'muted', 'accent']) {
      const value = given.get(key);
      if (value) out.set(key, value);
    }
  }
  return `#${out}`;
}
