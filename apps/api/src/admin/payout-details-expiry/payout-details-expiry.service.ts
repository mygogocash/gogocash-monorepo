import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types, type ClientSession } from 'mongoose';

import { NotificationService } from 'src/notification/notification.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  bangkokCalendarDate,
  formatBangkokDate,
} from 'src/ops-alert/thai-bank-calendar';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  bankTransferPayoutAmount,
  liveCompanionMongoFilter,
  type DualPayoutCompanionRow,
} from 'src/withdraw/withdraw-dual-payout';
import { withdrawalNotificationInput } from 'src/withdraw/withdraw-notification';
import { PAYOUT_DETAILS_EXPIRED_REJECTION_CODE } from 'src/withdraw/withdraw-rejection-code';
import {
  AWAITING_PAYOUT_DETAILS,
  canonicalWithdrawStatus,
  isReservedWithdrawStatus,
} from 'src/withdraw/withdraw-status';

import { AdminActivityService } from '../activity/admin-activity.service';
import { releaseWithdrawReservation } from '../withdraw-reservation-release';
import {
  canExpireOnDeadline,
  isNoticeLate,
  payoutDeadlineFrom,
} from './payout-details-expiry';

/** Who the audit rows say ended the request (#3473). */
const PAYOUT_DETAILS_EXPIRY_ACTOR_ID = 'system:payout-details-expiry';

/**
 * Rows read per pass per tick. A backlog above this is finished by the next
 * daily tick, oldest first; every row is still stamped from its own tick, so no
 * request is expired early.
 */
const BATCH_LIMIT = 500;

export interface PayoutDetailsExpirySweepResult {
  /** Deadlines stamped this tick (dry run: how many would be). */
  readonly stamped: number;
  /** Deadline notices sent this tick (dry run: how many would be). */
  readonly noticed: number;
  /** Requests ended this tick (dry run: how many would be). */
  readonly expired: number;
  /** Requests the expiry guard refused: their notice was too late. */
  readonly refused: number;
  /** Requests whose ending could not run; ops was told, once per day. */
  readonly blocked: number;
  /** Requests the compare-and-set found already changed, left alone. */
  readonly skipped: number;
}

type Counts = { -readonly [K in keyof PayoutDetailsExpirySweepResult]: number };

/** The fields of a withdrawal row this job reads, as Mongo returns them. */
interface PayoutRow {
  _id: Types.ObjectId;
  user_id?: Types.ObjectId;
  currency?: string;
  method?: string;
  amount_total?: number;
  withdraw_fee_final?: number;
  coupon_id?: unknown;
  payout_correction_requested_at?: Date | null;
  payout_correction_expires_at?: Date | null;
  payout_correction_noticed_at?: Date | null;
}

type BlockedReason =
  'companion_reserved' | 'companion_mismatch' | 'release_failed';

/** Member-free wording for the ops alert. */
const BLOCKED_TEXT: Record<BlockedReason, string> = {
  companion_reserved: 'A MyCashback half is still reserved in another state.',
  companion_mismatch: 'A MyCashback half could not be moved with the request.',
  release_failed: 'The reservation could not be released; nothing was changed.',
};

/** Thrown inside the expiry transaction, so the whole request rolls back. */
class PayoutDetailsExpiryBlockedError extends Error {
  constructor(readonly reason: 'companion_reserved' | 'companion_mismatch') {
    super(reason);
    this.name = 'PayoutDetailsExpiryBlockedError';
  }
}

type ExpiryWrite =
  | { readonly kind: 'skipped' }
  | {
      readonly kind: 'expired';
      readonly ended: PayoutRow;
      readonly companionAmountTotal: number;
      readonly movedCompanions: number;
    };

const STAMP_FILTER = {
  status: AWAITING_PAYOUT_DETAILS,
  method: 'bank_transfer',
  parent_withdraw_id: null,
};

function rejectionReasonFor(requestedAt: Date | null): string {
  return requestedAt
    ? `Expired: payout details not updated within 15 days (asked ${bangkokDayKey(requestedAt)}).`
    : 'Expired: payout details not updated within 15 days.';
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

/**
 * The record a request's notices are built from. The amount is the same wire
 * amount the admin notices use: the GoGoCash half plus the MyCashback halves,
 * less the fee.
 */
function noticeRecord(
  row: PayoutRow,
  companionTotals: ReadonlyMap<string, number>,
) {
  return {
    _id: row._id,
    user_id: row.user_id,
    amount_net: bankTransferPayoutAmount(
      row.amount_total,
      companionTotals.get(String(row._id)) ?? 0,
      row.withdraw_fee_final,
    ),
    currency: row.currency,
    method: row.method,
  };
}

/**
 * Ends a bank-transfer request that its member did not answer within 15 days
 * (#3473), and keeps the 15 days honest on the way: the first daily tick stamps
 * each open request with a deadline, and a notice tells the member the date.
 *
 * Three passes per tick, in this order:
 *  1. Stamp. An open request with no deadline gets now + 15 days, then its
 *     deadline notice. A new ask is stamped at the next daily tick, so its
 *     deadline is at most a day later than ask + 15 days. The stamp and the
 *     notice are written in the same pass, so the notice is never more than a
 *     dispatch away from the stamp the expiry guard checks.
 *  2. Retry. A stamped request whose notice did not go out is noticed again. If
 *     its stamp is more than a minute old, the deadline restarts from now first,
 *     so the member always gets 15 days from the notice.
 *  3. Expire. A request past its deadline, whose notice passes the expiry guard,
 *     is rejected with `rejection_code: payout_details_expired` and released by
 *     the same helper the admin reject uses. A request the member fixed, an
 *     admin acted on, or a re-ask moved is skipped. A request that cannot be
 *     ended is left reserved, and ops is alerted once per request per day.
 *
 * MONEY. Every write is a compare-and-set on the state the row was read in,
 * and each ending is one transaction. The job never moves money itself: a
 * released row leaves the reserved statuses, and balances follow.
 */
@Injectable()
export class PayoutDetailsExpiryService {
  private readonly logger = new Logger(PayoutDetailsExpiryService.name);

  constructor(
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private readonly goGoPassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>,
    @InjectModel(WithdrawFeeCouponRedemption.name)
    private readonly withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>,
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly withdrawFeeCouponModel: Model<WithdrawFeeCoupon>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    private readonly notifications: NotificationService,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /**
   * One daily tick. `apply: false` reads and counts what a write would do, and
   * writes nothing. The caller has already checked the switch and the gates.
   */
  async sweep({
    apply,
    now = new Date(),
  }: {
    apply: boolean;
    now?: Date;
  }): Promise<PayoutDetailsExpirySweepResult> {
    if (!apply) return this.countOnly(now);
    const counts: Counts = {
      stamped: 0,
      noticed: 0,
      expired: 0,
      refused: 0,
      blocked: 0,
      skipped: 0,
    };
    await this.stampPass(now, counts);
    await this.retryNoticePass(now, counts);
    await this.expirePass(now, counts);
    return counts;
  }

  private async stampPass(now: Date, counts: Counts): Promise<void> {
    const rows = await this.findRows(
      { ...STAMP_FILTER, payout_correction_expires_at: null },
      { createdAt: 1 },
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of rows) {
      try {
        const expiresAt = payoutDeadlineFrom(now);
        const stamp = await this.withdrawModel
          .updateOne(
            {
              _id: row._id,
              status: AWAITING_PAYOUT_DETAILS,
              method: 'bank_transfer',
              payout_correction_expires_at: null,
              payout_correction_requested_at:
                row.payout_correction_requested_at ?? null,
            },
            { $set: { payout_correction_expires_at: expiresAt } },
          )
          .exec();
        if (stamp.matchedCount !== 1) {
          counts.skipped += 1;
          continue;
        }
        counts.stamped += 1;
        await this.sendDeadlineNotice(row, expiresAt, now, companionTotals);
        counts.noticed += 1;
      } catch (error) {
        this.logger.error(
          `Payout-details expiry: a deadline could not be stamped (${errorName(error)}).`,
        );
      }
    }
  }

  private async retryNoticePass(now: Date, counts: Counts): Promise<void> {
    const rows = await this.findRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: { $ne: null },
        payout_correction_noticed_at: null,
      },
      { payout_correction_expires_at: 1 },
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of rows) {
      try {
        let expiresAt = row.payout_correction_expires_at as Date;
        if (isNoticeLate(expiresAt, now)) {
          // Stamped long ago and never noticed: restart the clock now, so the
          // notice and the deadline are the same moment and the guard holds.
          const restarted = payoutDeadlineFrom(now);
          const restamp = await this.withdrawModel
            .updateOne(
              {
                _id: row._id,
                status: AWAITING_PAYOUT_DETAILS,
                method: 'bank_transfer',
                payout_correction_expires_at: expiresAt,
                payout_correction_noticed_at: null,
                payout_correction_requested_at:
                  row.payout_correction_requested_at ?? null,
              },
              { $set: { payout_correction_expires_at: restarted } },
            )
            .exec();
          if (restamp.matchedCount !== 1) {
            counts.skipped += 1;
            continue;
          }
          expiresAt = restarted;
        }
        await this.sendDeadlineNotice(row, expiresAt, now, companionTotals);
        counts.noticed += 1;
      } catch (error) {
        this.logger.error(
          `Payout-details expiry: a deadline notice could not be sent (${errorName(error)}).`,
        );
      }
    }
  }

  private async expirePass(now: Date, counts: Counts): Promise<void> {
    const rows = await this.findRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: { $lte: now },
      },
      { payout_correction_expires_at: 1 },
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of rows) {
      if (!canExpireOnDeadline(row)) {
        counts.refused += 1;
        this.logger.warn(
          'Payout-details expiry refused a request: its notice is not 15 days before its deadline.',
        );
        continue;
      }
      const outcome = await this.expireOne(row, now, companionTotals);
      counts[outcome] += 1;
    }
  }

  /**
   * Ends one request in one transaction. Returns what happened; never throws,
   * so one request cannot stop the batch.
   */
  private async expireOne(
    row: PayoutRow,
    now: Date,
    companionTotals: ReadonlyMap<string, number>,
  ): Promise<'expired' | 'skipped' | 'blocked'> {
    const id = row._id;
    const requestedAt = row.payout_correction_requested_at ?? null;
    const expiresAt = row.payout_correction_expires_at as Date;

    let write: ExpiryWrite;
    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      write = await session.withTransaction(async (): Promise<ExpiryWrite> => {
        const ended = (await this.withdrawModel
          .findOneAndUpdate(
            {
              _id: id,
              status: AWAITING_PAYOUT_DETAILS,
              method: 'bank_transfer',
              payout_correction_requested_at: requestedAt,
              payout_correction_expires_at: expiresAt,
            },
            {
              $set: {
                status: 'rejected',
                rejection_code: PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
                rejection_reason: rejectionReasonFor(requestedAt),
              },
            },
            { returnDocument: 'after', session },
          )
          .exec()) as unknown as PayoutRow | null;
        // The member fixed it, an admin acted, or a re-ask moved the clock.
        if (!ended) return { kind: 'skipped' };

        const companions = (await this.withdrawModel
          .find(liveCompanionMongoFilter(id))
          .session(session!)
          .lean()
          .exec()) as unknown as DualPayoutCompanionRow[];
        // A MyCashback half still reserved in another state would stay
        // reserved after the parent is released. Refuse, rather than leave it.
        const reservedElsewhere = companions.some(
          (companion) =>
            isReservedWithdrawStatus(companion.status) &&
            canonicalWithdrawStatus(companion.status) !==
              AWAITING_PAYOUT_DETAILS,
        );
        if (reservedElsewhere) {
          throw new PayoutDetailsExpiryBlockedError('companion_reserved');
        }
        const awaitingCompanions = companions.filter(
          (companion) =>
            canonicalWithdrawStatus(companion.status) ===
            AWAITING_PAYOUT_DETAILS,
        ).length;
        const companionAmountTotal = companions.reduce(
          (sum, companion) => sum + (Number(companion.amount_total) || 0),
          0,
        );

        const moved = await this.withdrawModel
          .updateMany(
            {
              parent_withdraw_id: id,
              mycashback_voided_at: null,
              status: AWAITING_PAYOUT_DETAILS,
            },
            {
              $set: {
                status: 'rejected',
                rejection_code: PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
              },
            },
            { session },
          )
          .exec();
        // Every awaiting half must move with the parent, or none does.
        if (Number(moved.matchedCount ?? 0) !== awaitingCompanions) {
          throw new PayoutDetailsExpiryBlockedError('companion_mismatch');
        }

        await releaseWithdrawReservation(
          {
            goGoPassBenefitRedemptionModel: this.goGoPassBenefitRedemptionModel,
            withdrawFeeCouponRedemptionModel:
              this.withdrawFeeCouponRedemptionModel,
            withdrawFeeCouponModel: this.withdrawFeeCouponModel,
            adminActivity: this.adminActivity,
          },
          {
            withdrawId: id,
            couponId: ended.coupon_id,
            previousStatus: AWAITING_PAYOUT_DETAILS,
            nextStatus: 'rejected',
            releaseLabel: 'payout details expiry',
            actor: {
              actor_type: 'system',
              actor_id: PAYOUT_DETAILS_EXPIRY_ACTOR_ID,
            },
            session,
          },
        );

        await this.adminActivity.appendRequired(
          {
            actor_type: 'system',
            actor_id: PAYOUT_DETAILS_EXPIRY_ACTOR_ID,
            action: 'withdraw.status_changed',
            entity_type: 'withdraw',
            entity_id: String(id),
            summary: `Withdraw status ${AWAITING_PAYOUT_DETAILS} → rejected: payout details not updated within 15 days`,
            metadata: {
              from: AWAITING_PAYOUT_DETAILS,
              to: 'rejected',
              rejection_code: PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
              requested_at: requestedAt,
              expires_at: expiresAt,
              companion_status_changes: awaitingCompanions,
            },
          },
          session,
        );

        return {
          kind: 'expired',
          ended,
          companionAmountTotal,
          movedCompanions: awaitingCompanions,
        };
      });
    } catch (error) {
      const reason: BlockedReason =
        error instanceof PayoutDetailsExpiryBlockedError
          ? error.reason
          : 'release_failed';
      this.logger.error(
        `Payout-details expiry: one request could not be ended (${reason}, ${errorName(error)}).`,
      );
      await this.alertBlocked(row, now, companionTotals, reason);
      return 'blocked';
    } finally {
      await session?.endSession();
    }

    if (write.kind !== 'expired') return 'skipped';
    await this.announceExpired(
      write.ended,
      requestedAt,
      expiresAt,
      write.companionAmountTotal,
    );
    return 'expired';
  }

  /**
   * The member's notice and the ops alert, after the commit. Neither can change
   * the outcome: the request has already ended, so a failed send is logged.
   */
  private async announceExpired(
    ended: PayoutRow,
    requestedAt: Date | null,
    expiresAt: Date,
    companionAmountTotal: number,
  ): Promise<void> {
    const amount = bankTransferPayoutAmount(
      ended.amount_total,
      companionAmountTotal,
      ended.withdraw_fee_final,
    );
    try {
      await this.notifications.dispatch(
        withdrawalNotificationInput('withdrawal.payout_details_expired', {
          _id: ended._id,
          user_id: ended.user_id,
          amount_net: amount,
          currency: ended.currency,
          method: ended.method,
        }),
      );
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the member notice failed (${errorName(error)}).`,
      );
    }
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.withdrawal.payout_details_expired',
        occurrenceId: String(ended._id),
        vars: {
          amount: amount.toFixed(2),
          currency: String(ended.currency ?? ''),
          method: String(ended.method ?? 'bank_transfer'),
          reference: String(ended._id),
          userRef: String(ended.user_id ?? '').slice(-6),
          occurredAt: requestedAt?.toISOString(),
          dueAt: formatBangkokDate(bangkokCalendarDate(expiresAt)),
        },
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the ops alert failed (${errorName(error)}).`,
      );
    }
  }

  /**
   * One ops alert per request per Bangkok day while its ending is blocked. The
   * day is in the occurrence id, so a retry the same day is a duplicate for the
   * ops ledger and the next day alerts again.
   */
  private async alertBlocked(
    row: PayoutRow,
    now: Date,
    companionTotals: ReadonlyMap<string, number>,
    reason: BlockedReason,
  ): Promise<void> {
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.withdrawal.payout_details_expiry_blocked',
        occurrenceId: `${String(row._id)}:${bangkokDayKey(now)}`,
        vars: {
          amount: bankTransferPayoutAmount(
            row.amount_total,
            companionTotals.get(String(row._id)) ?? 0,
            row.withdraw_fee_final,
          ).toFixed(2),
          currency: String(row.currency ?? ''),
          method: String(row.method ?? 'bank_transfer'),
          reference: String(row._id),
          userRef: String(row.user_id ?? '').slice(-6),
          blockedReason: BLOCKED_TEXT[reason],
        },
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the blocked alert failed (${errorName(error)}).`,
      );
    }
  }

  /**
   * The deadline notice. The occurrence is the request and its deadline, so a
   * later re-ask with a new deadline can notify again, and a retry of the same
   * deadline is a duplicate. The notice is recorded only after it is sent.
   */
  private async sendDeadlineNotice(
    row: PayoutRow,
    expiresAt: Date,
    now: Date,
    companionTotals: ReadonlyMap<string, number>,
  ): Promise<void> {
    const base = withdrawalNotificationInput(
      'withdrawal.payout_details_requested',
      noticeRecord(row, companionTotals),
    );
    const dueAt = expiresAt.toISOString();
    await this.notifications.dispatch({
      ...base,
      occurrenceId: `${String(row._id)}:${dueAt}`,
      vars: { ...base.vars, dueAt },
    });
    await this.withdrawModel
      .updateOne(
        {
          _id: row._id,
          status: AWAITING_PAYOUT_DETAILS,
          method: 'bank_transfer',
          payout_correction_expires_at: expiresAt,
          payout_correction_requested_at:
            row.payout_correction_requested_at ?? null,
        },
        { $set: { payout_correction_noticed_at: now } },
      )
      .exec();
  }

  /**
   * Dry run: the same selections, counted, with nothing written or sent.
   * `expired` counts only requests the guard would let end.
   */
  private async countOnly(now: Date): Promise<PayoutDetailsExpirySweepResult> {
    const stamp = await this.findRows(
      { ...STAMP_FILTER, payout_correction_expires_at: null },
      { createdAt: 1 },
    );
    const retry = await this.findRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: { $ne: null },
        payout_correction_noticed_at: null,
      },
      { payout_correction_expires_at: 1 },
    );
    const due = await this.findRows(
      { ...STAMP_FILTER, payout_correction_expires_at: { $lte: now } },
      { payout_correction_expires_at: 1 },
    );
    const expired = due.filter(canExpireOnDeadline).length;
    return {
      stamped: stamp.length,
      noticed: stamp.length + retry.length,
      expired,
      refused: due.length - expired,
      blocked: 0,
      skipped: 0,
    };
  }

  private findRows(
    filter: Record<string, unknown>,
    sort: Record<string, 1 | -1>,
  ): Promise<PayoutRow[]> {
    return this.withdrawModel
      .find(filter)
      .sort(sort)
      .limit(BATCH_LIMIT)
      .lean()
      .exec() as unknown as Promise<PayoutRow[]>;
  }

  /**
   * The MyCashback halves of the given requests, summed per request, in one
   * read. Used for the notice and alert amounts; the expiry transaction reads
   * its own halves again.
   */
  private async liveCompanionTotals(
    rows: readonly PayoutRow[],
  ): Promise<Map<string, number>> {
    const totals = new Map<string, number>();
    if (rows.length === 0) return totals;
    const companions = (await this.withdrawModel
      .find({
        parent_withdraw_id: { $in: rows.map((row) => row._id) },
        mycashback_voided_at: null,
      })
      .lean()
      .exec()) as unknown as Array<{
      parent_withdraw_id?: Types.ObjectId | string;
      amount_total?: number;
    }>;
    for (const companion of companions) {
      const parent = String(companion.parent_withdraw_id ?? '');
      if (!parent) continue;
      totals.set(
        parent,
        (totals.get(parent) ?? 0) + (Number(companion.amount_total) || 0),
      );
    }
    return totals;
  }
}
