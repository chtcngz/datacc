import type { QueryStatus } from './types';

/** What a running query says about itself while others are before it. */
export function queueLabel(position: number | undefined): string | null {
  if (!position) return null;
  return position === 1 ? 'Waiting for a running query to end' : `Waiting, ${position - 1} before it`;
}

/** The place in the queue to show, if any. */
export function queuePositionOf(status: QueryStatus): number | undefined {
  return status.state === 'queued' ? status.position : undefined;
}
