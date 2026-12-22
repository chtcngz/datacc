import type { ConnectionLimits } from './types';

/** The server's own defaults, for a data source that has not been connected yet. */
export const DEFAULT_LIMITS: ConnectionLimits = {
  statementTimeoutSec: 30,
  lockTimeoutSec: 5,
  idleTxTimeoutSec: 300,
  maxConnections: 10,
  maxQueries: 3,
  readOnly: false,
  giveWay: true,
  live: false,
};

/** Those of a live server. */
export const LIVE_LIMITS: ConnectionLimits = {
  statementTimeoutSec: 10,
  lockTimeoutSec: 2,
  idleTxTimeoutSec: 60,
  maxConnections: 5,
  maxQueries: 1,
  readOnly: true,
  giveWay: true,
  live: true,
};

type NumberLimit = Exclude<keyof ConnectionLimits, 'readOnly' | 'giveWay' | 'live'>;

export interface LimitField {
  key: NumberLimit;
  label: string;
  unit: string;
  hint: string;
  min: number;
  max: number;
}

const WEEK = 7 * 24 * 3600;

export const LIMIT_FIELDS: LimitField[] = [
  { key: 'statementTimeoutSec', label: 'Query time limit:', unit: 'seconds', hint: 'A query that runs longer is stopped. 0: no limit', min: 0, max: WEEK },
  { key: 'lockTimeoutSec', label: 'Lock wait limit:', unit: 'seconds', hint: 'How long to wait for others, or keep them waiting with an open transaction. 0: no limit', min: 0, max: WEEK },
  { key: 'idleTxTimeoutSec', label: 'Idle transaction:', unit: 'seconds', hint: 'An open transaction nobody uses is rolled back. 0: after 30 minutes', min: 0, max: WEEK },
  { key: 'maxConnections', label: 'Connections:', unit: 'at most', hint: 'For the whole server, consoles included', min: 3, max: 100 },
  { key: 'maxQueries', label: 'Queries at once:', unit: 'at most', hint: 'More of them wait their turn', min: 1, max: 100 },
];

/** The value for the text of a field; null if it is not one. */
export function parseLimit(field: LimitField, text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= field.min && n <= field.max ? n : null;
}
