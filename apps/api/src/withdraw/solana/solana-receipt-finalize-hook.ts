import { Injectable, Logger } from '@nestjs/common';

/** Injection token of the hook the watcher finalizes matched receipts through. */
export const SOLANA_RECEIPT_FINALIZE_HOOK = 'SOLANA_RECEIPT_FINALIZE_HOOK';

/**
 * One row whose receipt the watcher found at `finalized`, at the address
 * derived from the configured vault and the row's payout id, with the
 * owner, size, discriminator, bump and `(payout_id, recipient, amount)`
 * tuple all matching (§3.8). The watcher asks only for T12 (§8.2: from
 * `reserved`, `sending` or `needs_review`); `submitted` rows are the
 * reconciler's T9.
 */
export interface SolanaReceiptFinalizeRequest {
  readonly withdrawalId: string;
  /** The state the watcher read; the hook's compare-and-set filters on it. */
  readonly fromState: 'reserved' | 'sending' | 'needs_review';
  readonly receiptAddress: string;
  /** Context slot of the finalized receipt read. */
  readonly receiptSlot: bigint;
}

/**
 * `finalized`: the row moved to `finalized`. `unchanged`: the hook's own
 * checks or its compare-and-set did not move it (for example a lost race).
 * `deferred`: no ledger transition is wired yet.
 */
export type SolanaReceiptFinalizeOutcome =
  'finalized' | 'unchanged' | 'deferred';

/**
 * The normal finalize path the watcher calls (§9.3 step 6). A5 (#2989)
 * provides it with the reconciler's exact checks and the one short ledger
 * transaction (`solana-ledger-transitions.ts`); the watcher calls it only
 * after every chain read, never inside a transaction of its own.
 */
export interface SolanaReceiptFinalizeHook {
  finalizeFromReceipt(
    request: SolanaReceiptFinalizeRequest,
  ): Promise<SolanaReceiptFinalizeOutcome>;
}

/**
 * The provider until A5 replaces it: changes nothing. The row stays
 * non-terminal, its balance stays reserved, and the next tick finds the
 * receipt again.
 */
@Injectable()
export class DeferredSolanaReceiptFinalizeHook implements SolanaReceiptFinalizeHook {
  private readonly logger = new Logger(DeferredSolanaReceiptFinalizeHook.name);

  finalizeFromReceipt(
    request: SolanaReceiptFinalizeRequest,
  ): Promise<SolanaReceiptFinalizeOutcome> {
    this.logger.warn(
      `solana_watcher_finalize_deferred withdrawal_id=${request.withdrawalId} from=${request.fromState}`,
    );
    return Promise.resolve('deferred');
  }
}
