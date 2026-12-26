import { useEffect, useRef, useSyncExternalStore } from 'react';
import { deleteKept, fetchKept, generateQueryId, putKept } from './api';
import { findKept, keepPayload, keepRequest, type KeepRequest, type KeptConnection } from './keptSources';
import type { DataSourceConfig, EngineMode, KafkaConnectPayload, NatsConnectPayload, RedisConnectPayload, RedisDataSourceConfig } from './types';

// The connections that datacc on this computer keeps from one run to the next. The datacc of a server,
// and the one in Rıhtım, keeps none: there `on` stays false.
interface Kept {
  on: boolean;
  /** Why nothing outlives this run. */
  problem: string;
  list: readonly KeptConnection[];
}

let kept: Kept = { on: false, problem: '', list: [] };
const listeners = new Set<() => void>();

function set(patch: Partial<Kept>) {
  kept = { ...kept, ...patch };
  listeners.forEach((tell) => tell());
}

export const keptNow = (): Kept => kept;

export function useKept(): Kept {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => kept,
  );
}

export async function loadKept(): Promise<void> {
  const { connections, problem } = await fetchKept();
  set({ on: true, list: connections, problem: problem ?? '' });
}

// One after another, so that a later change is not overtaken by an earlier one.
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const done = line.then(work);
  line = done.catch(() => {});
  return done;
}

function keep(id: string, request: KeepRequest): Promise<void> {
  return inTurn(async () => {
    const saved = await putKept(id, request);
    const known = kept.list.some((k) => k.id === id);
    set({ list: known ? kept.list.map((k) => (k.id === id ? saved : k)) : [...kept.list, saved] });
  });
}

const failed = (err: unknown) => set({ problem: err instanceof Error ? err.message : 'the connection could not be saved' });

export function forgetKept(id: string): void {
  if (!kept.on) return;
  set({ list: kept.list.filter((k) => k.id !== id) });
  void inTurn(() => deleteKept(id)).catch(failed);
}

/** Forgets the data sources that were taken off a list. */
export function forgetMissing(before: readonly { id: string }[], after: readonly { id: string }[]): void {
  for (const ds of before) if (!after.some((d) => d.id === ds.id)) forgetKept(ds.id);
}

/** Keeps a connection that was made through the form. */
export async function keepConnected(engine: 'kafka' | 'nats' | 'redis', payload: KafkaConnectPayload | NatsConnectPayload | RedisConnectPayload): Promise<void> {
  if (!kept.on) return;
  const before = findKept(kept.list, engine, payload);
  await keep(before?.id ?? generateQueryId(), keepPayload(engine, payload, before)).catch(failed);
}

/** Notes that a kept connection was used. */
export function touchKept(k: KeptConnection): void {
  void keep(k.id, { engine: k.engine, name: k.name, data: { ...k.data }, keep: k.secrets, used: true }).catch(failed);
}

/** Keeps the data sources of a list as they change. */
export function useKeepSources(engine: 'postgres' & EngineMode, sources: readonly DataSourceConfig[]): void;
export function useKeepSources(engine: 'redis' & EngineMode, sources: readonly RedisDataSourceConfig[]): void;
export function useKeepSources(engine: 'postgres' | 'redis', sources: readonly (DataSourceConfig | RedisDataSourceConfig)[]): void {
  const sent = useRef(new Map<string, string>());
  useEffect(() => {
    if (!kept.on) return;
    for (const ds of sources) {
      if (ds.transient) continue;
      const request = keepRequest(engine, ds);
      const now = JSON.stringify([request, ds.usedAt ?? 0]);
      const before = sent.current.get(ds.id);
      sent.current.set(ds.id, now);
      if (before === now) continue;
      const used = Boolean(ds.usedAt) && (before === undefined || (JSON.parse(before) as [unknown, number])[1] !== ds.usedAt);
      // As it was read from there.
      if (before === undefined && !used && kept.list.some((k) => k.id === ds.id)) continue;
      void keep(ds.id, { ...request, used }).catch(failed);
    }
  }, [engine, sources]);
}
