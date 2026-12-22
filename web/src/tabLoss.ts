import { countPendingChanges } from './sqlPreview.ts';
import type { ConsoleTab, TxStatus } from './types';

/** What an action on a tab would throw away. */
export interface TabLoss {
  /** Staged edits that are not submitted. */
  pending: number;
  /** An open transaction, which its connection's end rolls back. */
  tx: Exclude<TxStatus, 'idle'> | null;
}

/**
 * - `reload` reads the tab's rows again: its staged edits point at the old ones.
 * - `close` also ends the tab's connection (closing the tab, or moving it to another database).
 * - `disconnect` ends the connection but keeps the tab.
 */
export type TabAction = 'reload' | 'close' | 'disconnect';

type LossyTab = Pick<ConsoleTab, 'pendingChanges' | 'txStatus'>;

export function lossOf(tab: LossyTab | undefined, action: TabAction): TabLoss | null {
  if (!tab) return null;
  const pending = action === 'disconnect' ? 0 : countPendingChanges(tab.pendingChanges).total;
  const tx = action === 'reload' || tab.txStatus === 'idle' ? null : tab.txStatus;
  return pending > 0 || tx ? { pending, tx } : null;
}

/** The sentences of the question asked before the loss. */
export function describeLoss(loss: TabLoss, title: string): string[] {
  const lines: string[] = [];
  if (loss.pending > 0) {
    lines.push(
      loss.pending === 1
        ? `1 change in ${title} is not submitted.`
        : `${loss.pending} changes in ${title} are not submitted.`,
    );
  }
  if (loss.tx) lines.push(`The open transaction of ${title} will be rolled back.`);
  return lines;
}
