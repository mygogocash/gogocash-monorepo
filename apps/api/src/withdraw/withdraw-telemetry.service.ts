import { Injectable, Logger, Optional } from '@nestjs/common';
import { amountBand } from '@gogocash/analytics-schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { hashAnalyticsId } from 'src/analytics/actor-key';
import { NotificationService } from 'src/notification/notification.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  type WithdrawBlockReason,
  type WithdrawFailureReason,
} from './withdraw-analytics';

/**
 * Post-commit withdrawal side effects: PDPA-safe analytics emits, internal ops
 * alerts and member lifecycle notifications. Every method is fire-and-forget
 * and none of them touches money state or a Mongo session; callers invoke them
 * only after the write that justifies the event has durably committed.
 *
 * Extracted verbatim from WithdrawService (review item F16) so the money
 * service no longer carries the telemetry plumbing.
 */
@Injectable()
export class WithdrawTelemetryService {
  // The log context stays 'WithdrawService' on purpose: these lines were
  // emitted under that name before the extraction, and log searches and
  // alerts keyed on it must keep matching.
  private readonly logger = new Logger('WithdrawService');

  constructor(
    private readonly notifications: NotificationService,
    // Required, not @Optional(): an ops alert that silently never fires is worse
    // than a loud boot failure, because nothing anywhere would say so. Nest
    // raising UnknownDependenciesException on a missing OpsAlertModule import is
    // caught by `ops-alert.module.spec.ts` before it can reach a deploy.
    private readonly opsAlerts: OpsAlertService,
    @Optional() private readonly analytics?: AnalyticsService,
  ) {}

  /**
   * PDPA-safe withdraw funnel emit. Always called AFTER the durable write that
   * justifies the event — never inside `session.withTransaction` (Mongo may
   * retry the callback). Fire-and-forget: analytics must not fail a payout.
   */
  captureWithdrawRequested(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    currency?: string;
    withdrawalId?: string;
  }): void {
    if (!this.analytics) return;
    this.analytics
      .capture(
        'withdraw_requested',
        { userId: input.userId, platform: 'api' },
        {
          withdraw_method: input.withdrawMethod,
          amount_band: amountBand(input.amount),
          currency: input.currency,
          ...(input.withdrawalId
            ? {
                withdrawal_id_hash: hashAnalyticsId(
                  'withdrawal',
                  input.withdrawalId,
                ),
              }
            : {}),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for withdraw_requested: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  /**
   * Internal ops alert for a new withdrawal request.
   *
   * Same discipline as `captureWithdrawRequested`: called only AFTER the
   * reservation transaction has durably committed, never inside
   * `session.withTransaction` (Mongo may retry the callback), and never on an
   * idempotent replay.
   *
   * Fire-and-forget with an explicit `.catch()` rather than a bare `void`.
   * `OpsAlertService.dispatch` is documented never to throw — but a bare `void`
   * on a promise that rejects anyway is an UNHANDLED REJECTION, which terminates
   * the Node process. Staking API liveness on another class keeping a
   * documentation promise is not a trade worth making for an internal alert.
   *
   * PDPA: the member is identified only by the last 6 hex of their id. An ops
   * distribution mailbox is a wider audience than one inbox, so no email, phone,
   * bank account, or wallet address may cross this boundary.
   */
  alertOpsWithdrawRequested(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    currency?: string;
    withdrawalId: string;
  }): void {
    const amount = Number(input.amount ?? Number.NaN);
    this.opsAlerts
      .dispatch({
        event: 'ops.withdrawal.requested',
        // The withdrawal id is the occurrence identity, so a retried request that
        // resolves to the same record cannot produce a second alert.
        occurrenceId: input.withdrawalId,
        vars: {
          amount: Number.isFinite(amount) ? amount.toFixed(2) : '',
          currency: input.currency ?? '',
          method: input.withdrawMethod,
          reference: input.withdrawalId,
          userRef: input.userId.slice(-6),
          occurredAt: new Date().toISOString(),
        },
      })
      .catch(() => {
        // Recipient and provider detail must not reach the logs; the event name
        // plus the ops ledger is enough to correlate.
        this.logger.error(
          'Ops alert for a new withdrawal request could not be dispatched.',
        );
      });
  }

  /**
   * Internal ops receipt after money actually left — bank Approve with slip,
   * or MiniPay mark-paid. Same PDPA and fire-and-forget rules as
   * {@link alertOpsWithdrawRequested}.
   */
  alertOpsWithdrawPaid(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    currency?: string;
    withdrawalId: string;
  }): void {
    const amount = Number(input.amount ?? Number.NaN);
    this.opsAlerts
      .dispatch({
        event: 'ops.withdrawal.paid',
        occurrenceId: input.withdrawalId,
        vars: {
          amount: Number.isFinite(amount) ? amount.toFixed(2) : '',
          currency: input.currency ?? '',
          method: input.withdrawMethod,
          reference: input.withdrawalId,
          userRef: input.userId.slice(-6),
          occurredAt: new Date().toISOString(),
        },
      })
      .catch(() => {
        this.logger.error(
          'Ops alert for a paid withdrawal could not be dispatched.',
        );
      });
  }

  captureWithdrawBlocked(input: {
    userId: string;
    blockReason: WithdrawBlockReason;
    amount?: number;
  }): void {
    if (!this.analytics) return;
    this.analytics
      .capture(
        'withdraw_blocked',
        { userId: input.userId, platform: 'api' },
        {
          block_reason: input.blockReason,
          amount_band: amountBand(input.amount),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for withdraw_blocked: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  captureCashbackWithdrawSuccess(input: {
    userId: string;
    withdrawMethod: string;
    amount: number | undefined;
    createdAt?: Date | string | null;
    withdrawalId?: string;
  }): void {
    if (!this.analytics) return;
    let processing_duration_h: number | undefined;
    if (input.createdAt) {
      const createdMs = new Date(input.createdAt).getTime();
      if (Number.isFinite(createdMs)) {
        processing_duration_h =
          Math.round(((Date.now() - createdMs) / 3_600_000) * 100) / 100;
      }
    }
    this.analytics
      .capture(
        'cashback_withdraw_success',
        { userId: input.userId, platform: 'api' },
        {
          withdraw_method: input.withdrawMethod,
          amount_band: amountBand(input.amount),
          ...(processing_duration_h !== undefined
            ? { processing_duration_h }
            : {}),
          ...(input.withdrawalId
            ? {
                withdrawal_id_hash: hashAnalyticsId(
                  'withdrawal',
                  input.withdrawalId,
                ),
              }
            : {}),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for cashback_withdraw_success: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  captureWithdrawFailed(input: {
    userId: string;
    failureReason: WithdrawFailureReason;
    amount?: number;
    withdrawalId?: string;
  }): void {
    if (!this.analytics) return;
    this.analytics
      .capture(
        'withdraw_failed',
        { userId: input.userId, platform: 'api' },
        {
          failure_reason: input.failureReason,
          amount_band: amountBand(input.amount),
          ...(input.withdrawalId
            ? {
                withdrawal_id_hash: hashAnalyticsId(
                  'withdrawal',
                  input.withdrawalId,
                ),
              }
            : {}),
        },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for withdraw_failed: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  /**
   * Fire-and-forget notification for a withdrawal lifecycle transition.
   *
   * Called only AFTER the state transition has durably won, so a member is never
   * told about a transition that did not happen. Swallows every error: mail is
   * not allowed to fail a payout that already settled on-chain. Idempotency is
   * the notification service's job — the withdrawal id is the occurrence id, so
   * a replayed admin action cannot email twice.
   */
  async notifyWithdrawTransition(
    event:
      | 'withdrawal.requested'
      | 'withdrawal.approved'
      | 'withdrawal.paid'
      | 'withdrawal.rejected'
      | 'withdrawal.returned',
    record: {
      _id: unknown;
      user_id: unknown;
      amount_net?: number;
      currency?: string;
      method?: string;
    },
    /**
     * Member-facing explanation, only meaningful for `withdrawal.rejected`. Kept
     * out of `record` on purpose: this is notification copy, not a field of the
     * withdrawal document. Never pass the internal `flag_reason` through here —
     * "on_chain_record_failed" is an operator string, not an explanation.
     */
    reason?: string,
  ): Promise<void> {
    try {
      const reference = String(record._id ?? '');
      const amountNet = Number(record.amount_net ?? 0);
      await this.notifications.dispatch({
        userId: String(record.user_id ?? ''),
        event,
        occurrenceId: reference,
        vars: {
          amount: Number.isFinite(amountNet) ? amountNet.toFixed(2) : '',
          currency: String(record.currency ?? ''),
          method: String(record.method ?? ''),
          reference,
          ...(reason ? { reason } : {}),
        },
      });
    } catch {
      this.logger.error(
        `Withdrawal notification dispatch threw for event ${event}; the withdrawal transition is unaffected.`,
      );
    }
  }
}
