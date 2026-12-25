import type { EngineMode } from '../types';
import { KafkaLogoIcon, NatsLogoIcon, PostgresLogoIcon, RedisLogoIcon } from './Icons';

const ICONS = { postgres: PostgresLogoIcon, redis: RedisLogoIcon, kafka: KafkaLogoIcon, nats: NatsLogoIcon };

export function EngineIcon({ engine, size }: { engine: EngineMode; size: number }) {
  const Icon = ICONS[engine];
  return <Icon size={size} />;
}
