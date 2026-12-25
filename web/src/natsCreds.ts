import { useSyncExternalStore } from 'react';

/** A .creds file Rıhtım found in the workspace. Its content is asked for once it is chosen. */
export interface FoundCreds {
  id: string;
  name: string;
  user: string;
  system: boolean;
  expired: boolean;
}

export function readFound(value: unknown): FoundCreds[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string')
    .slice(0, 64)
    .map((x) => ({ id: x.id, name: x.name, user: typeof x.user === 'string' ? x.user : '', system: x.system === true, expired: x.expired === true }));
}

const host = typeof window === 'undefined' || window.parent === window ? null : window.parent;
let found: readonly FoundCreds[] = [];
const listeners = new Set<() => void>();
let waiting: { id: string; done: (text: string) => void } | null = null;

if (host) {
  window.addEventListener('message', (event) => {
    const msg = event.data as { type?: string; files?: unknown; id?: unknown; text?: unknown } | null;
    if (event.source !== host) return;
    if (msg?.type === 'nats-creds') {
      found = readFound(msg.files);
      listeners.forEach((tell) => tell());
    }
    if (msg?.type === 'nats-creds-text' && waiting && msg.id === waiting.id) {
      waiting.done(typeof msg.text === 'string' ? msg.text : '');
      waiting = null;
    }
  });
}

export const askFoundCreds = () => host?.postMessage({ type: 'nats-creds-load' }, '*');

/** The content of one; '' if it cannot be read any more. */
export function readCreds(id: string): Promise<string> {
  return new Promise((done) => {
    waiting = { id, done };
    host?.postMessage({ type: 'nats-creds-read', id }, '*');
  });
}

export function useFoundCreds(): readonly FoundCreds[] {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => found,
  );
}
