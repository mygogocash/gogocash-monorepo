import { Injectable, Logger } from '@nestjs/common';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import type { SolanaReviewReason } from './solana-claim-state';
import { solanaBalanceAlertFigures } from './solana-watcher-checks';

/**
 * The sender's and reconciler's ops alerts (contract v0 §9.1 to §9.3), sent
 * only after the write that justifies them committed. Fire-and-forget: an
 * alert that cannot be sent is logged and never fails or retries the tick.
 *
 * Alerts carry the withdrawal id, a masked member reference (last 6 hex of
 * the member id), a reason code and the cluster: never a wallet address, a
 * signature, the RPC URL or a key (§9.3).
 */
@Injectable()
export class SolanaRailAlerts {
  private readonly logger = new Logger(SolanaRailAlerts.name);

  constructor(private readonly opsAlerts: OpsAlertService) {}

  payoutNeedsReview(input: {
    readonly withdrawalId: string;
    readonly userId: string;
    readonly reason: SolanaReviewReason;
    readonly cluster?: string;
    readonly at: Date;
  }): void {
    this.send('ops.solana.payout_needs_review', {
      // One alert per move into needs_review.
      occurrenceId: `${input.withdrawalId}:${input.reason}:${input.at.getTime()}`,
      vars: {
        reason: input.reason,
        reference: input.withdrawalId,
        userRef: input.userId.slice(-6),
        ...(input.cluster ? { cluster: input.cluster } : {}),
        occurredAt: input.at.toISOString(),
      },
    });
  }

  /**
   * At most one per cluster per UTC day: every held row re-raises it, and
   * the watcher's balance check (#2990) uses the same occurrence id. Both
   * send the observed balance and the configured limit in the same format
   * (`solanaBalanceAlertFigures`), so the day's one email always says how
   * much is left, whichever loop raised it first.
   */
  balanceLow(input: {
    readonly kind: 'vault_low' | 'fee_payer_low';
    readonly withdrawalId: string;
    readonly cluster: string;
    /** Atomic USDC for `vault_low`, lamports for `fee_payer_low`; null if unreadable. */
    readonly balance: bigint | null;
    /** `SOLANA_WITHDRAW_VAULT_LOW_ATOMIC` or `SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS`. */
    readonly threshold: bigint;
    readonly at: Date;
  }): void {
    this.send(`ops.solana.${input.kind}`, {
      occurrenceId: `${input.kind}:${input.cluster}:${input.at
        .toISOString()
        .slice(0, 10)}`,
      vars: {
        ...solanaBalanceAlertFigures(
          input.kind,
          input.balance,
          input.threshold,
        ),
        cluster: input.cluster,
        reference: input.withdrawalId,
        occurredAt: input.at.toISOString(),
      },
    });
  }

  private send(
    event:
      | 'ops.solana.payout_needs_review'
      | 'ops.solana.vault_low'
      | 'ops.solana.fee_payer_low',
    payload: { occurrenceId: string; vars: Record<string, string> },
  ): void {
    this.opsAlerts
      .dispatch({ event, ...payload })
      .catch((error: unknown) =>
        this.logger.error(
          `solana_rail_alert_failed event=${event} error=${
            error instanceof Error ? error.name : 'unknown'
          }`,
        ),
      );
  }
}
