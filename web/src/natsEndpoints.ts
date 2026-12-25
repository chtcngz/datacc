import { useSyncExternalStore } from 'react';
import { readEndpoints, rememberEndpoint } from './natsForm';
import type { NatsEndpoint } from './types';

// The servers connected to before. In memory; Rıhtım, which shows datacc in a frame, keeps them over a restart.
let endpoints: readonly NatsEndpoint[] = [];
const listeners = new Set<() => void>();
const host = window.parent === window ? null : window.parent;

function set(next: readonly NatsEndpoint[]) {
  endpoints = next;
  listeners.forEach((tell) => tell());
}

window.addEventListener('message', (event) => {
  const msg = event.data as { type?: string; list?: unknown } | null;
  if (!host || event.source !== host || msg?.type !== 'nats-endpoints') return;
  // What was connected to before the answer came stays in front.
  set([...endpoints].reverse().reduce(rememberEndpoint, readEndpoints(msg.list)));
});
host?.postMessage({ type: 'nats-endpoints-load' }, '*');

function save(next: NatsEndpoint[]) {
  set(next);
  host?.postMessage({ type: 'nats-endpoints-save', list: next }, '*');
}

export const addEndpoint = (e: NatsEndpoint) => save(rememberEndpoint(endpoints, e));
export const forgetEndpoint = (e: NatsEndpoint) => save(endpoints.filter((x) => x !== e));

export function useEndpoints(): readonly NatsEndpoint[] {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => endpoints,
  );
}
