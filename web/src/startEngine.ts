import type { EngineMode } from './types';

/** The engine to open with: the preferred one if it is connected, else PostgreSQL, else Redis; null if neither is. */
export function startEngine(pgReady: boolean, redisReady: boolean, preferred?: EngineMode): EngineMode | null {
  if (preferred === 'redis' && redisReady) return 'redis';
  if (pgReady) return 'postgres';
  return redisReady ? 'redis' : null;
}
