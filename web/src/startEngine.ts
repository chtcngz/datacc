import { ENGINES } from './engines.ts';
import type { EngineMode } from './types';

/** The engine to open with: the preferred one if it is connected, else the first that is; null if none is. */
export function startEngine(connected: readonly EngineMode[], preferred?: EngineMode): EngineMode | null {
  if (preferred && connected.includes(preferred)) return preferred;
  return ENGINES.find((engine) => connected.includes(engine)) ?? null;
}
