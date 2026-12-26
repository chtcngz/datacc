import { ENGINES } from './engines.ts';
import type { EngineMode } from './types';

/**
 * The program around datacc (Rıhtım) may have a page of its own for each service: with engines=host after
 * "#", a click on another engine is asked of it first (SPEC 5.12). It shows that service itself, or
 * answers engine-stay, and datacc switches as it does alone.
 */
export const hostHasEngines = (hash: string): boolean => new URLSearchParams(hash.replace(/^#/, '')).get('engines') === 'host';

/** The server an engine is connected to, without its port: "a:9092,b:9092" is a. */
export function serverName(address: string | undefined): string {
  const first = (address ?? '').split(',')[0].trim();
  const ipv6 = /^\[([^\]]+)\]/.exec(first);
  if (ipv6) return ipv6[1];
  return first.split(':').length > 2 ? first : first.replace(/:\d+$/, '');
}

/** The engine an engine-stay answer names; null for any other message. */
export function stayEngine(data: unknown): EngineMode | null {
  const msg = data as { type?: unknown; engine?: unknown } | null;
  if (typeof msg !== 'object' || msg === null || msg.type !== 'engine-stay') return null;
  return ENGINES.find((engine) => engine === msg.engine) ?? null;
}

const host = typeof window === 'undefined' || window.parent === window || !hostHasEngines(window.location.hash) ? null : window.parent;

/** Asks the program around datacc to show the engine; false if there is none that would. */
export function askHost(engine: EngineMode, server: string): boolean {
  if (!host) return false;
  host.postMessage({ type: 'engine-open', engine, host: server }, '*');
  return true;
}

/** Calls stay with each engine datacc is to show itself after all; returns what ends it. */
export function onStay(stay: (engine: EngineMode) => void): () => void {
  if (!host) return () => {};
  const heard = (event: MessageEvent) => {
    const engine = event.source === host ? stayEngine(event.data) : null;
    if (engine) stay(engine);
  };
  window.addEventListener('message', heard);
  return () => window.removeEventListener('message', heard);
}
