import type { EngineMode } from './types';

/** What datacc connects to, in the order of the rail. */
export const ENGINES: readonly EngineMode[] = ['postgres', 'redis', 'kafka', 'nats'];

/** The short names under the icons of the rail. */
export const RAIL_NAME: Record<EngineMode, string> = {
  postgres: 'Postgres',
  redis: 'Redis',
  kafka: 'Kafka',
  nats: 'NATS',
};

export const ENGINE_LABEL: Record<EngineMode, string> = {
  postgres: 'PostgreSQL',
  redis: 'Redis',
  kafka: 'Kafka',
  nats: 'NATS',
};
