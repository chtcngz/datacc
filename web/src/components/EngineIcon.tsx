import type { EngineMode } from '../types';
import { KafkaLogoIcon, PostgresLogoIcon, RedisLogoIcon } from './Icons';

const ICONS = { postgres: PostgresLogoIcon, redis: RedisLogoIcon, kafka: KafkaLogoIcon };

export function EngineIcon({ engine, size }: { engine: EngineMode; size: number }) {
  const Icon = ICONS[engine];
  return <Icon size={size} />;
}
