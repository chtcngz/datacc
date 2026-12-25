import type { EngineMode } from './types';

/** What datacc connects to, in the order of the rail. */
export const ENGINES: readonly EngineMode[] = ['postgres', 'redis', 'kafka'];

export const ENGINE_LABEL: Record<EngineMode, string> = {
  postgres: 'PostgreSQL',
  redis: 'Redis',
  kafka: 'Kafka',
};
