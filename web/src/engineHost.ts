import { hostService, type HostService } from './httpService.ts';
import { ENGINES } from './engines.ts';
import { isReadOnlySql } from './sqlStatement.ts';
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

/** An SQL text the program around datacc has for a console: from a service's log, say. */
export interface HostSql {
  id: string;
  sql: string;
  /** '' is the one datacc is connected to. */
  database: string;
  run: boolean;
}

/** What a sql-open asks for; null for any other message. It runs only where it is asked to and the SQL only reads. */
export function hostSql(data: unknown): HostSql | null {
  const msg = data as { type?: unknown; id?: unknown; sql?: unknown; database?: unknown; run?: unknown } | null;
  if (typeof msg !== 'object' || msg === null || msg.type !== 'sql-open') return null;
  if (typeof msg.id !== 'string' || !msg.id || typeof msg.sql !== 'string' || !msg.sql.trim()) return null;
  const database = typeof msg.database === 'string' ? msg.database : '';
  return { id: msg.id, sql: msg.sql, database, run: msg.run === true && isReadOnlySql(msg.sql) };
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

/**
 * Gives open each SQL the program around datacc sends, once: it is sent again until it is answered, and it
 * is answered only when open took it (it does not while PostgreSQL is not connected). Returns what ends it.
 */
export function onHostSql(open: (sql: HostSql) => boolean): () => void {
  if (!host) return () => {};
  let last = '';
  const heard = (event: MessageEvent) => {
    const sql = event.source === host ? hostSql(event.data) : null;
    if (!sql || (sql.id !== last && !open(sql))) return;
    last = sql.id;
    host.postMessage({ type: 'sql-opened', id: sql.id, ran: sql.run }, '*');
  };
  window.addEventListener('message', heard);
  return () => window.removeEventListener('message', heard);
}

/** Whether a program around datacc gives it the services of a workspace. */
export const hasHost = host !== null;
export const tellHost = (message: { type: string } & Record<string, unknown>): void => host?.postMessage(message, '*');

/** Gives open each service whose requests the program around datacc wants shown, once. Returns what ends it. */
export function onHostService(open: (service: HostService) => boolean): () => void {
  if (!host) return () => {};
  let last = '';
  const heard = (event: MessageEvent) => {
    const service = event.source === host ? hostService(event.data) : null;
    if (service && service.id !== last && open(service)) last = service.id;
  };
  window.addEventListener('message', heard);
  return () => window.removeEventListener('message', heard);
}
