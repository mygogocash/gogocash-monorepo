import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types, type ClientSession } from 'mongoose';

import {
  WriteFenceLostError,
  currentWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import {
  NotificationService,
  type NotificationDispatchStatus,
} from 'src/notification/notification.service';
import { verifiedEmailRecipient } from 'src/notification/verified-email-recipient';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { User } from 'src/user/schemas/user.schema';
import { bangkokDayKey, nextBangkokDayStart } from 'src/utils/bangkok-day';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  bankTransferPayoutAmount,
  liveCompanionMongoFilter,
  type DualPayoutCompanionRow,
} from 'src/withdraw/withdraw-dual-payout';
import {
  WithdrawalsBrakeError,
  assertWithdrawalsEnabledForJob,
} from 'src/withdraw/withdraw-gate';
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
  NOTICE_TOLERANCE_MS,
  PAYOUT_CORRECTION_REMINDER_LEAD_MS,
  PAYOUT_CORRECTION_WINDOW_MS,
  canExpireOnDeadline,
  isNoticeLate,
  payoutCorrectionClockUnset,
  payoutDeadlineFrom,
} from './payout-details-expiry';

/** Who the audit rows say ended the request (#3473). */
const PAYOUT_DETAILS_EXPIRY_ACTOR_ID = 'system:payout-details-expiry';

/**
 * Rows read per pass per tick, after the held members are left out (R2-M1). A
 * backlog above this is finished by the next daily tick, oldest first; every row
 * is still stamped from its own tick, so no request is expired early.
 */
const BATCH_LIMIT = 500;

/** How many ids an ops digest lists before it counts the rest (#3473). */
const DIGEST_LIST_LIMIT = 20;

export interface PayoutDetailsExpirySweepResult {
  /** Deadlines stamped this tick (dry run: how many would be). */
  readonly stamped: number;
  /**
   * Deadline notices the member was sent this tick (dry run: how many would be
   * attempted).
   */
  readonly noticed: number;
  /**
   * Deadline notices that did not go out: the send failed, or the notice was
   * already claimed. Dry run: 0, because a dry run sends nothing.
   */
  readonly notice_failed: number;
  /**
   * Requests held because the member has no verified email or no account: not
   * stamped, not noticed, not ended, and listed in the digest. Counted over every
   * awaiting request, so the dry run reports the same figure. A notice refused
   * for want of a channel at send time is counted here too.
   */
  readonly notice_no_channel: number;
  /**
   * Day-12 reminders sent this tick (dry run: how many would be claimed). Each
   * deadline gets at most one, claimed before it is sent.
   */
  readonly reminded: number;
  /** Reminders claimed this tick whose send did not report `sent`. Never retried. */
  readonly remind_unsent: number;
  /** Requests ended this tick (dry run: how many would be). */
  readonly expired: number;
  /** Requests the expiry guard refused: their notice was too late. */
  readonly refused: number;
  /** Requests whose ending could not run; ops was told, once per day. */
  readonly blocked: number;
  /** Requests the compare-and-set found already changed, left alone. */
  readonly skipped: number;
  /**
   * Clocks cleared: a held request's deadline and notice, or a refused request's
   * notice (dry run: how many would be). A clear only unsets clock fields, so it
   * ends nothing and sends nothing (R3-L2).
   */
  readonly clock_cleared: number;
}

type Counts = { -readonly [K in keyof PayoutDetailsExpirySweepResult]: number };

/**
 * The sweep ended on a write fence refusal (#6358 Part 2). `counts` is what the
 * tick did before it; the refused request is not in them.
 */
export class PayoutDetailsExpiryFenceRefusedError extends WriteFenceLostError {
  constructor(readonly counts: PayoutDetailsExpirySweepResult) {
    super();
  }
}

/**
 * #6758: the sweep ended on the master brake (`WITHDRAWALS_ENABLED=false`),
 * read before a row or as the last step of an ending. `counts` is what the
 * tick did before it; the row the brake stopped is not in them.
 */
export class PayoutDetailsExpiryBrakeError extends WithdrawalsBrakeError {
  constructor(readonly counts: PayoutDetailsExpirySweepResult) {
    super();
  }
}

/** How a deadline notice ended. `error`: the row could not be saved (#3473). */
type NoticeOutcome = NotificationDispatchStatus | 'error';

/** Why a member has no email channel (#3473, founder option B). */
type NoChannelOutcome = 'no_verified_email' | 'no_account';

/** Why a request is in the digest: held for want of a channel, or not sent. */
type UndeliveredOutcome =
  | NoChannelOutcome
  | 'failed'
  | 'skipped_opted_out'
  /** #5724 slice 3.2: the member's address had a hard bounce or a complaint. */
  | 'skipped_undeliverable'
  | 'skipped_duplicate'
  | 'error';

/**
 * The plain words an ops digest uses for each reason a request is listed. The
 * key order is the order the digest's counts are written in.
 */
const UNDELIVERED_TEXT: Readonly<Record<UndeliveredOutcome, string>> = {
  failed: 'send failed',
  no_verified_email: 'no verified email',
  no_account: 'no account',
  skipped_opted_out: 'opted out of email',
  skipped_undeliverable: 'email address bounced or complained',
  skipped_duplicate: 'already claimed',
  error: 'database error',
};

/**
 * The order the digest lists requests in: failed sends, database errors and
 * already-claimed first, held requests last, so a failing send is always named
 * (R2-L1).
 */
const DIGEST_ORDER: Readonly<Record<UndeliveredOutcome, number>> = {
  failed: 0,
  error: 1,
  skipped_duplicate: 2,
  skipped_opted_out: 3,
  skipped_undeliverable: 3,
  no_verified_email: 4,
  no_account: 4,
};

/** The digest outcome for each dispatch outcome that did not send. */
const UNDELIVERED_OF: Readonly<
  Record<Exclude<NoticeOutcome, 'sent'>, UndeliveredOutcome>
> = {
  failed: 'failed',
  skipped_no_verified_email: 'no_verified_email',
  skipped_unknown_user: 'no_account',
  skipped_opted_out: 'skipped_opted_out',
  skipped_undeliverable: 'skipped_undeliverable',
  skipped_duplicate: 'skipped_duplicate',
  error: 'error',
};

/**
 * What one tick acted on that ops should hear about. Held requests are not in
 * here: the held total comes from `HeldRequests`.
 */
interface TickFindings {
  /** Requests that ended this tick. */
  readonly ended: string[];
  /** Requests acted on this tick whose notice did not go out, and why. */
  readonly undelivered: Array<{
    readonly id: string;
    readonly outcome: UndeliveredOutcome;
  }>;
}

/**
 * The requests held this tick: their member has no verified email, or there is no
 * account. Decided once, before any stamp, restamp, send or end, from every
 * awaiting request (#3473, option B; R2-M1).
 */
interface HeldRequests {
  /** Every held request. */
  readonly total: number;
  /** The held requests by reason, for the digest's outcome text. */
  readonly byReason: Readonly<Record<NoChannelOutcome, number>>;
  /** The held members. Every read that acts on a request leaves them out. */
  readonly memberIds: readonly Types.ObjectId[];
}

/** The fields of a withdrawal row this job reads, as Mongo returns them. */
interface PayoutRow {
  _id: Types.ObjectId;
  user_id?: Types.ObjectId;
  status?: string;
  rejection_code?: string;
  currency?: string;
  method?: string;
  amount_total?: number;
  withdraw_fee_final?: number;
  coupon_id?: unknown;
  payout_correction_requested_at?: Date | null;
  payout_correction_expires_at?: Date | null;
  payout_correction_noticed_at?: Date | null;
  payout_correction_reminded_at?: Date | null;
}

/** The account fields the email channel rule reads (#3473, option B). */
interface AccountFields {
  _id: Types.ObjectId;
  email?: string;
  email_verified?: boolean;
}

/** What the primary says about an ending that was attempted (#3473 L2, R2-L6). */
type CommitCheck =
  | { readonly state: 'committed'; readonly row: PayoutRow }
  | { readonly state: 'not_committed' }
  | { readonly state: 'unknown' };

type BlockedReason =
  | 'companion_reserved'
  | 'companion_mismatch'
  | 'release_failed'
  | 'notice_not_on_time'
  | 'outcome_unknown'
  | 'fence_check_failed';

/** Member-free wording for the ops alert. */
const BLOCKED_TEXT: Record<BlockedReason, string> = {
  companion_reserved: 'A MyCashback half is still reserved in another state.',
  companion_mismatch: 'A MyCashback half could not be moved with the request.',
  release_failed: 'The reservation could not be released; nothing was changed.',
  notice_not_on_time:
    'The deadline notice did not go out 15 days before the deadline, so the request was left open. Its notice is sent again on the next daily run.',
  outcome_unknown:
    'The ending could not be confirmed. Open the request to check whether it is still reserved.',
  fence_check_failed:
    'The scheduler lock could not be checked, so nothing was changed. The next daily run tries again.',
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
    };

const STAMP_FILTER = {
  status: AWAITING_PAYOUT_DETAILS,
  method: 'bank_transfer',
  parent_withdraw_id: null,
};

/**
 * The expiry guard as a Mongo filter, for the dry run's count. It must agree
 * with `canExpireOnDeadline`, which still gates every real write.
 */
const GUARD_PASSES: Record<string, unknown> = {
  payout_correction_noticed_at: { $ne: null },
  $expr: {
    $gte: [
      '$payout_correction_expires_at',
      {
        $add: [
          '$payout_correction_noticed_at',
          PAYOUT_CORRECTION_WINDOW_MS - NOTICE_TOLERANCE_MS,
        ],
      },
    ],
  },
};

/**
 * The member filter of every read that acts on a request. A held member's
 * requests are left out, and so is a request with no member on file, so held
 * requests can never fill the window of rows a pass reads (R2-M1).
 */
function unheldMembers(held: HeldRequests): Record<string, unknown> {
  return { user_id: { $nin: held.memberIds, $ne: null } };
}

/**
 * The requests a day-12 reminder is due for at `now` (#3473): told their
 * deadline, not reminded yet, and the deadline still ahead but at most
 * PAYOUT_CORRECTION_REMINDER_LEAD_MS away. The caller adds the member filter.
 */
function reminderDueFilter(now: Date): Record<string, unknown> {
  return {
    ...STAMP_FILTER,
    payout_correction_expires_at: {
      $gt: now,
      $lte: new Date(now.getTime() + PAYOUT_CORRECTION_REMINDER_LEAD_MS),
    },
    payout_correction_noticed_at: { $ne: null },
    payout_correction_reminded_at: null,
  };
}

/**
 * The deadline a notice sent at `noticeTime` carries: 15 days on, moved to the
 * end of that Bangkok day, so the day the notice states is the last day the
 * member can answer on (#3473 M1).
 */
function deadlineFor(noticeTime: Date): Date {
  return nextBangkokDayStart(payoutDeadlineFrom(noticeTime));
}

/**
 * #6758: one pass's rows, one at a time, for as long as the master brake
 * (`WITHDRAWALS_ENABLED=false`) is not set. The brake is read before each row
 * is handed out, outside the row's own `try`, so a brake set while the tick
 * runs ends the sweep before the next row is touched: `WithdrawalsBrakeError`
 * leaves the pass, and `sweep` reports what the tick did before it.
 */
function* untilWithdrawalsBrake<T>(rows: readonly T[]): Generator<T> {
  for (const row of rows) {
    assertWithdrawalsEnabledForJob();
    yield row;
  }
}

/** The first ids an ops digest lists, joined, and how many it leaves out. */
function listedIds(ids: readonly string[]): {
  items: string;
  overflow: number;
} {
  const listed = ids.slice(0, DIGEST_LIST_LIMIT);
  return { items: listed.join(', '), overflow: ids.length - listed.length };
}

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
 * Four passes per tick, in this order:
 *  1. Stamp. An open request with no deadline gets one, then its deadline notice.
 *     The deadline is 15 days from the tick, moved to the end of that Bangkok
 *     day, so the day the notice states is the last day the member can answer
 *     on. A new ask is stamped at the next daily tick, so its deadline is at most
 *     a day later than ask + 15 days. The stamp and the notice are written in the
 *     same pass, so the notice is never more than a dispatch away from the stamp
 *     the expiry guard checks.
 *  2. Retry. A stamped request whose notice did not go out is noticed again on
 *     the next daily tick. Its deadline restarts from that tick first, so the
 *     notice that goes out starts the 15 days. A request already attempted this
 *     tick is not retried in the same tick.
 *  3. Remind. A request whose member was told its deadline gets one reminder
 *     from day 12 (the third day before the stated last day) until the
 *     deadline, never after it. It is claimed with a compare-and-set on
 *     `payout_correction_reminded_at` before it is sent, so reruns and restarts
 *     never send it twice.
 *  4. Expire. A request past its deadline, whose notice passes the expiry guard,
 *     is rejected with `rejection_code: payout_details_expired` and released by
 *     the same helper the admin reject uses. A request the member fixed, an
 *     admin acted on, or a re-ask moved is skipped. A request that cannot be
 *     ended is left reserved, and ops is alerted once per request per day.
 *
 * Held requests (#3473, founder option B). A request whose member has no verified
 * email, or no account, is held. The held members are decided once per tick,
 * before any write or send, from every awaiting request, and every pass reads its
 * requests with those members left out, so held requests cannot crowd out the
 * rest of the backlog (R2-M1). A held request is never stamped, noticed or ended.
 * A held request that still carries a deadline or a notice loses both, with a
 * compare-and-set, so that once the member can be emailed again it gets a fresh
 * 15-day deadline and notice (R2-L2). Refused requests lose their notice in the
 * same way, so the next run sends a fresh one (R2-L4).
 *
 * A send that fails, or a member who loses their email between the decision and
 * the send, still writes the dated in-app row on that day, and push or LINE where
 * enabled (R2-L3). The notice is not recorded, so the request cannot end on it,
 * and the next run decides again.
 *
 * Ops hears about a tick once per kind, not once per request: one digest of the
 * requests listed (held, or a notice that did not go out), and one digest of the
 * requests ended.
 *
 * MONEY. Every write is a compare-and-set on the state the row was read in,
 * and each ending is one transaction. The job never moves money itself: a
 * released row leaves the reserved statuses, and balances follow.
 *
 * Write fence (#6358 Part 2). When the daily run carries the scheduler lock's
 * fence (the cron sets it; an admin route never does), each ending's first write
 * is the fence check. A run that lost the lock since it started commits nothing
 * for that request, and the sweep ends there with `WriteFenceLostError`: never
 * a `blocked` count or alert, because nothing was attempted on the request.
 *
 * Withdrawal brake (#6758). The job runs on the worker, so it reads the master
 * brake (`WITHDRAWALS_ENABLED=false`) in the worker's own environment: the
 * cron when the tick starts, every pass before each row, and each ending as
 * the last step of its transaction. A brake read mid-tick ends the sweep with
 * `PayoutDetailsExpiryBrakeError`: the rows not reached are left as they are,
 * and an ending in flight is aborted, so it commits nothing and is never a
 * `blocked` count or alert.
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
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    private readonly notifications: NotificationService,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /**
   * One daily tick. `apply: false` reads and counts what a write would do, and
   * writes nothing. The caller has already checked the switch and the gates.
   * Rejects with `WriteFenceLostError` when the run's write fence refuses an
   * ending; the digests of what this tick already did are still sent.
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
      notice_failed: 0,
      notice_no_channel: 0,
      reminded: 0,
      remind_unsent: 0,
      expired: 0,
      refused: 0,
      blocked: 0,
      skipped: 0,
      clock_cleared: 0,
    };
    // Decided before any pass writes or sends anything. If this read fails, the
    // tick fails with nothing stamped, sent or ended.
    const held = await this.heldRequests();
    counts.notice_no_channel = held.total;
    const findings: TickFindings = { ended: [], undelivered: [] };
    try {
      const attempted = await this.stampPass(now, counts, findings, held);
      await this.retryNoticePass(now, counts, findings, attempted, held);
      await this.remindPass(now, counts, held);
      await this.expirePass(now, counts, findings, held);
      await this.clearHeldClocks(counts, held);
    } catch (error) {
      // #6358 Part 2: the cron logs what this tick did before the refusal.
      if (error instanceof WriteFenceLostError) {
        throw new PayoutDetailsExpiryFenceRefusedError({ ...counts });
      }
      // #6758: and what it did before the brake.
      if (error instanceof WithdrawalsBrakeError) {
        throw new PayoutDetailsExpiryBrakeError({ ...counts });
      }
      throw error;
    } finally {
      // Sent even when a later read fails: a request listed this tick is news to
      // ops whatever happened after it. Neither digest can throw.
      await this.alertUndelivered(findings, held, now);
      await this.alertEnded(findings.ended, now);
    }
    return counts;
  }

  /** Returns the ids whose deadline notice was attempted this tick. */
  private async stampPass(
    now: Date,
    counts: Counts,
    findings: TickFindings,
    held: HeldRequests,
  ): Promise<Set<string>> {
    const attempted = new Set<string>();
    const rows = await this.findRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: null,
        ...unheldMembers(held),
      },
      { createdAt: 1 },
    );
    if (rows.length === 0) return attempted;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      const id = String(row._id);
      try {
        const expiresAt = deadlineFor(now);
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
        attempted.add(id);
        this.recordNotice(
          await this.sendDeadlineNotice(row, expiresAt, companionTotals),
          id,
          counts,
          findings,
        );
      } catch (error) {
        this.logger.error(
          `Payout-details expiry: a deadline could not be stamped (${errorName(error)}).`,
        );
        this.recordNotice('error', id, counts, findings);
      }
    }
    return attempted;
  }

  private async retryNoticePass(
    now: Date,
    counts: Counts,
    findings: TickFindings,
    attempted: ReadonlySet<string>,
    held: HeldRequests,
  ): Promise<void> {
    const rows = await this.findRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: { $ne: null },
        payout_correction_noticed_at: null,
        ...unheldMembers(held),
      },
      { payout_correction_expires_at: 1 },
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      const id = String(row._id);
      // Stamped and attempted this tick already: the same notice would be a
      // duplicate of the one just sent or claimed.
      if (attempted.has(id)) continue;
      try {
        let expiresAt = row.payout_correction_expires_at as Date;
        if (isNoticeLate(expiresAt, now)) {
          // Stamped long ago and never noticed: restart the clock now, so the
          // notice and the deadline are the same moment and the guard holds.
          const restarted = deadlineFor(now);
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
        this.recordNotice(
          await this.sendDeadlineNotice(row, expiresAt, companionTotals),
          id,
          counts,
          findings,
        );
      } catch (error) {
        this.logger.error(
          `Payout-details expiry: a deadline notice could not be sent (${errorName(error)}).`,
        );
        this.recordNotice('error', id, counts, findings);
      }
    }
  }

  /**
   * The day-12 reminder (#3473). Held members are left out, as in every pass.
   *
   * Claimed before it is sent: a compare-and-set stamps
   * `payout_correction_reminded_at` on the state the row was read in, and only
   * the run that wins it sends. A rerun or a restart reads the stamp and sends
   * nothing; a crash between the stamp and the send loses that one reminder,
   * never doubles it. The dispatch is also keyed on the request and its
   * deadline. A new deadline clears the stamp (an ask or re-ask, a held
   * member's clock, a refused notice), so it gets a reminder of its own.
   */
  private async remindPass(
    now: Date,
    counts: Counts,
    held: HeldRequests,
  ): Promise<void> {
    const rows = await this.findRows(
      { ...reminderDueFilter(now), ...unheldMembers(held) },
      { payout_correction_expires_at: 1 },
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      try {
        const expiresAt = row.payout_correction_expires_at as Date;
        const claim = await this.withdrawModel
          .updateOne(
            {
              _id: row._id,
              status: AWAITING_PAYOUT_DETAILS,
              method: 'bank_transfer',
              payout_correction_expires_at: expiresAt,
              payout_correction_noticed_at: { $ne: null },
              payout_correction_reminded_at: null,
              payout_correction_requested_at:
                row.payout_correction_requested_at ?? null,
            },
            { $set: { payout_correction_reminded_at: now } },
          )
          .exec();
        if (claim.matchedCount !== 1) {
          counts.skipped += 1;
          continue;
        }
        const status = await this.sendReminder(row, expiresAt, companionTotals);
        if (status === 'sent') counts.reminded += 1;
        else counts.remind_unsent += 1;
      } catch (error) {
        // The claim did not land, so the next daily run tries again.
        this.logger.error(
          `Payout-details expiry: a reminder could not be claimed (${errorName(error)}).`,
        );
      }
    }
  }

  /**
   * The reminder itself: the deadline notice's record and `dueAt`, under its
   * own event, so its idempotency key differs from the notice's. Never throws;
   * returns the dispatch outcome.
   */
  private async sendReminder(
    row: PayoutRow,
    expiresAt: Date,
    companionTotals: ReadonlyMap<string, number>,
  ): Promise<NotificationDispatchStatus> {
    const base = withdrawalNotificationInput(
      'withdrawal.payout_details_reminder',
      noticeRecord(row, companionTotals),
    );
    const dueAt = new Date(expiresAt.getTime() - 1).toISOString();
    try {
      const { status } = await this.notifications.dispatch({
        ...base,
        occurrenceId: `${String(row._id)}:${dueAt}`,
        vars: { ...base.vars, dueAt },
      });
      return status;
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: a reminder threw (${errorName(error)}).`,
      );
      return 'failed';
    }
  }

  private async expirePass(
    now: Date,
    counts: Counts,
    findings: TickFindings,
    held: HeldRequests,
  ): Promise<void> {
    const rows = await this.findRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: { $lte: now },
        ...unheldMembers(held),
      },
      { payout_correction_expires_at: 1 },
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      if (!canExpireOnDeadline(row)) {
        counts.refused += 1;
        this.logger.warn(
          `Payout-details expiry refused request ${String(row._id)}: its notice is not 15 days before its deadline.`,
        );
        // The notice is cleared, so the next run restamps the request and sends a
        // fresh one (R2-L4). A request never noticed has no notice to clear.
        if (
          row.payout_correction_noticed_at &&
          (await this.clearRefusedNotice(row))
        ) {
          counts.clock_cleared += 1;
        }
        await this.alertBlocked(
          row,
          now,
          companionTotals,
          'notice_not_on_time',
        );
        continue;
      }
      const outcome = await this.expireOne(row, now, companionTotals, findings);
      counts[outcome] += 1;
    }
  }

  /**
   * Ends one request in one transaction. Returns what happened; never throws,
   * so one request cannot stop the batch, except `WriteFenceLostError`: the run
   * lost the scheduler lock, nothing was committed, and the sweep ends. And
   * `WithdrawalsBrakeError` (#6758): the brake was set while the ending ran,
   * its transaction was aborted, and the sweep ends.
   */
  private async expireOne(
    row: PayoutRow,
    now: Date,
    companionTotals: ReadonlyMap<string, number>,
    findings: TickFindings,
  ): Promise<'expired' | 'skipped' | 'blocked'> {
    const id = row._id;
    const requestedAt = row.payout_correction_requested_at ?? null;
    const expiresAt = row.payout_correction_expires_at as Date;

    let write: ExpiryWrite;
    let session: ClientSession | undefined;
    // Where the last attempt got to with the fence check, for the blocked reason.
    let fenceCheck = 'not_reached' as 'not_reached' | 'pending' | 'passed';
    try {
      session = await this.connection.startSession();
      write = await session.withTransaction(async (): Promise<ExpiryWrite> => {
        fenceCheck = 'pending';
        // #6358 Part 2: the first write, so a run that lost the scheduler lock
        // commits nothing. No fence outside the daily run, or with the switch off.
        await currentWriteFence()?.assertInSession(session!);
        fenceCheck = 'passed';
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
            { returnDocument: 'after', runValidators: true, session },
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

        // #6758: the brake, read again as the last step before the commit. A
        // brake set while this ending ran throws here and the driver aborts
        // the transaction, so nothing of it commits.
        assertWithdrawalsEnabledForJob();
        return { kind: 'expired', ended, companionAmountTotal };
      });
    } catch (error) {
      // The fence check is the first write of every attempt, so its refusal
      // means nothing committed: end the sweep, never count or alert it as
      // blocked (#6358 Part 2).
      if (error instanceof WriteFenceLostError) throw error;
      // #6758: thrown inside the transaction, which the driver aborted, so
      // nothing committed either: end the sweep the same way.
      if (error instanceof WithdrawalsBrakeError) throw error;
      // The commit may have landed though the driver raised. The primary says
      // which it was, before the ending is reported (#3473 L2, R2-L6).
      const check = await this.commitCheck(id, expiresAt);
      if (check.state !== 'committed') {
        const reason: BlockedReason =
          check.state === 'unknown'
            ? 'outcome_unknown'
            : error instanceof PayoutDetailsExpiryBlockedError
              ? error.reason
              : fenceCheck === 'pending' && currentWriteFence() !== null
                ? 'fence_check_failed'
                : 'release_failed';
        this.logger.error(
          `Payout-details expiry: one request could not be ended (${reason}, ${errorName(error)}).`,
        );
        await this.alertBlocked(row, now, companionTotals, reason);
        return 'blocked';
      }
      write = {
        kind: 'expired',
        ended: check.row,
        companionAmountTotal: companionTotals.get(String(id)) ?? 0,
      };
    } finally {
      await session?.endSession();
    }

    if (write.kind !== 'expired') return 'skipped';
    findings.ended.push(String(id));
    await this.announceExpired(write.ended, write.companionAmountTotal);
    return 'expired';
  }

  /**
   * What the primary says about an ending that was attempted: committed (rejected
   * with the code, on the deadline that was read), not committed, or unknown when
   * the read itself fails (#3473 L2, R2-L6).
   */
  private async commitCheck(
    id: Types.ObjectId,
    expiresAt: Date,
  ): Promise<CommitCheck> {
    let current: PayoutRow | null;
    try {
      current = (await this.withdrawModel
        .findById(id)
        .read('primary')
        .lean()
        .exec()) as unknown as PayoutRow | null;
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the primary re-read failed (${errorName(error)}).`,
      );
      return { state: 'unknown' };
    }
    if (
      !current ||
      current.status !== 'rejected' ||
      current.rejection_code !== PAYOUT_DETAILS_EXPIRED_REJECTION_CODE
    ) {
      return { state: 'not_committed' };
    }
    if (
      current.payout_correction_expires_at?.getTime() !== expiresAt.getTime()
    ) {
      return { state: 'not_committed' };
    }
    return { state: 'committed', row: current };
  }

  /**
   * The member's expiry notice, after the commit. The request has already ended,
   * so a failed send is logged and changes nothing else.
   */
  private async announceExpired(
    ended: PayoutRow,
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
  }

  /**
   * One ops alert per request per Bangkok day while its ending is blocked, or
   * its expiry was refused. The day is in the occurrence id, so a retry the same
   * day is a duplicate for the ops ledger and the next day alerts again.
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
          // Only an ending that could not be confirmed may already have ended, so
          // only its alert drops "still reserved" (R3-L1).
          ...(reason === 'outcome_unknown' ? { unconfirmed: 'yes' } : {}),
        },
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the blocked alert failed (${errorName(error)}).`,
      );
    }
  }

  /**
   * One digest a tick of the requests that ended. The occurrence is the Bangkok
   * day, so a second run the same day does not send it again.
   */
  private async alertEnded(
    endedIds: readonly string[],
    now: Date,
  ): Promise<void> {
    if (endedIds.length === 0) return;
    const { items, overflow } = listedIds(endedIds);
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.withdrawal.payout_details_expired',
        occurrenceId: bangkokDayKey(now),
        batchSize: endedIds.length,
        vars: {
          count: String(endedIds.length),
          items,
          ...(overflow > 0 ? { overflowCount: String(overflow) } : {}),
        },
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the ended-requests alert failed (${errorName(error)}).`,
      );
    }
  }

  /**
   * One digest a tick of the requests listed: those held for want of an email
   * channel, and those acted on whose notice did not go out. The count is the true
   * total, every held request included. The list names failed sends first, and
   * held requests last (R2-L1), capped at the list limit. A request whose notice
   * failed stays open and the notice is tried again at the next daily run. A
   * request whose member has no channel never ends by itself; ops acts on it by
   * hand. The occurrence is the Bangkok day, so a second run the same day does not
   * send it again.
   */
  private async alertUndelivered(
    findings: TickFindings,
    held: HeldRequests,
    now: Date,
  ): Promise<void> {
    const total = findings.undelivered.length + held.total;
    if (total === 0) return;
    const acted = [...findings.undelivered]
      .sort((a, b) => DIGEST_ORDER[a.outcome] - DIGEST_ORDER[b.outcome])
      .map((entry) => entry.id);
    const heldIds = held.total > 0 ? await this.heldSample(held) : [];
    const ids = [...acted, ...heldIds].slice(0, DIGEST_LIST_LIMIT);
    const overflow = total - ids.length;
    const tally = new Map<UndeliveredOutcome, number>();
    for (const { outcome } of findings.undelivered) {
      tally.set(outcome, (tally.get(outcome) ?? 0) + 1);
    }
    tally.set(
      'no_verified_email',
      (tally.get('no_verified_email') ?? 0) + held.byReason.no_verified_email,
    );
    tally.set(
      'no_account',
      (tally.get('no_account') ?? 0) + held.byReason.no_account,
    );
    const outcomes = (Object.keys(UNDELIVERED_TEXT) as UndeliveredOutcome[])
      .filter((outcome) => (tally.get(outcome) ?? 0) > 0)
      .map((outcome) => `${UNDELIVERED_TEXT[outcome]}: ${tally.get(outcome)}`)
      .join(', ');
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.withdrawal.payout_details_notice_undelivered',
        occurrenceId: bangkokDayKey(now),
        batchSize: total,
        vars: {
          count: String(total),
          outcomes,
          items: ids.join(', '),
          ...(overflow > 0 ? { overflowCount: String(overflow) } : {}),
        },
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the undelivered-notice alert failed (${errorName(error)}).`,
      );
    }
  }

  /**
   * Counts one deadline notice's outcome. A notice that did not go out is listed
   * for the tick's digest.
   */
  private recordNotice(
    outcome: NoticeOutcome,
    id: string,
    counts: Counts,
    findings: TickFindings,
  ): void {
    if (outcome === 'sent') {
      counts.noticed += 1;
      return;
    }
    if (
      outcome === 'skipped_no_verified_email' ||
      outcome === 'skipped_unknown_user' ||
      outcome === 'skipped_opted_out' ||
      // #5724 slice 3.2: like no verified email, no channel, not a failure.
      outcome === 'skipped_undeliverable'
    ) {
      counts.notice_no_channel += 1;
    } else {
      counts.notice_failed += 1;
    }
    findings.undelivered.push({ id, outcome: UNDELIVERED_OF[outcome] });
  }

  /**
   * The deadline notice. The occurrence is the request and its deadline, so a
   * later re-ask with a new deadline can notify again, and a retry of the same
   * deadline is a duplicate. The notice is recorded only when the dispatch reports
   * `sent`, and the time recorded is taken after the send, so the expiry guard
   * compares the moment the member was told. Returns the dispatch outcome.
   */
  private async sendDeadlineNotice(
    row: PayoutRow,
    expiresAt: Date,
    companionTotals: ReadonlyMap<string, number>,
  ): Promise<NotificationDispatchStatus> {
    const base = withdrawalNotificationInput(
      'withdrawal.payout_details_requested',
      noticeRecord(row, companionTotals),
    );
    // The notice names the last instant of the stated day, so the day it shows
    // is the last day the request can still be answered on.
    const dueAt = new Date(expiresAt.getTime() - 1).toISOString();
    let status: NotificationDispatchStatus;
    try {
      ({ status } = await this.notifications.dispatch({
        ...base,
        occurrenceId: `${String(row._id)}:${dueAt}`,
        vars: { ...base.vars, dueAt },
      }));
    } catch (error) {
      // dispatch never throws by contract. If it did, the notice did not go out.
      this.logger.error(
        `Payout-details expiry: a deadline notice threw (${errorName(error)}).`,
      );
      return 'failed';
    }
    if (status !== 'sent') return status;
    try {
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
          { $set: { payout_correction_noticed_at: new Date() } },
        )
        .exec();
    } catch (error) {
      // The member was told; only the record failed. The next daily run restamps
      // the request and sends again, so nothing is lost.
      this.logger.error(
        `Payout-details expiry: a sent deadline notice was not recorded (${errorName(error)}).`,
      );
    }
    return 'sent';
  }

  /**
   * The members with no email channel, decided once for this tick from every
   * awaiting request: one aggregate over the requests and one account read for
   * their members (#3473, option B; R2-M1). A request with no member on file has no
   * account.
   */
  private async heldRequests(): Promise<HeldRequests> {
    const groups = (await this.withdrawModel
      .aggregate([
        { $match: STAMP_FILTER },
        { $group: { _id: '$user_id', requests: { $sum: 1 } } },
      ])
      .exec()) as Array<{ _id: Types.ObjectId | null; requests: number }>;
    const reasons = await this.noChannelByMember(
      groups.map((group) => group._id),
    );
    const byReason: Record<NoChannelOutcome, number> = {
      no_verified_email: 0,
      no_account: 0,
    };
    const memberIds: Types.ObjectId[] = [];
    for (const group of groups) {
      const reason = group._id ? reasons.get(String(group._id)) : 'no_account';
      if (!reason) continue;
      byReason[reason] += group.requests;
      if (group._id) memberIds.push(group._id);
    }
    return {
      total: byReason.no_verified_email + byReason.no_account,
      byReason,
      memberIds,
    };
  }

  /**
   * The first held requests, oldest first, for the digest's list. One read,
   * capped at the list limit (R2-M1). A read that fails leaves the list empty; the
   * count is still the true total.
   */
  private async heldSample(held: HeldRequests): Promise<string[]> {
    try {
      const rows = await this.findRows(
        {
          ...STAMP_FILTER,
          $or: [{ user_id: { $in: held.memberIds } }, { user_id: null }],
        },
        { createdAt: 1 },
        DIGEST_LIST_LIMIT,
      );
      return rows.map((row) => String(row._id));
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the held requests could not be listed (${errorName(error)}).`,
      );
      return [];
    }
  }

  /**
   * A held request that still carries a deadline or a notice loses both, with a
   * compare-and-set on the state it was read in. Once the member can be emailed
   * again it is stamped and noticed afresh, with the full 15 days (R2-L2). A
   * request with no member on file is never read here, so it keeps its clock; it
   * has no member to notify, and the expiry never reads it either.
   */
  private async clearHeldClocks(
    counts: Counts,
    held: HeldRequests,
  ): Promise<void> {
    if (held.memberIds.length === 0) return;
    const rows = await this.findRows(
      {
        ...STAMP_FILTER,
        user_id: { $in: held.memberIds },
        $or: [
          { payout_correction_expires_at: { $ne: null } },
          { payout_correction_noticed_at: { $ne: null } },
        ],
      },
      { createdAt: 1 },
    );
    for (const row of untilWithdrawalsBrake(rows)) {
      try {
        const cleared = await this.withdrawModel
          .updateOne(
            {
              _id: row._id,
              status: AWAITING_PAYOUT_DETAILS,
              method: 'bank_transfer',
              payout_correction_expires_at:
                row.payout_correction_expires_at ?? null,
              payout_correction_noticed_at:
                row.payout_correction_noticed_at ?? null,
              payout_correction_requested_at:
                row.payout_correction_requested_at ?? null,
            },
            { $unset: payoutCorrectionClockUnset() },
          )
          .exec();
        if (cleared.matchedCount === 1) counts.clock_cleared += 1;
        else counts.skipped += 1;
      } catch (error) {
        this.logger.error(
          `Payout-details expiry: a held request's clock could not be cleared (${errorName(error)}).`,
        );
      }
    }
  }

  /**
   * A refused request's notice and reminder stamp are cleared, with a
   * compare-and-set on the state the refusal was read in. The next daily run then
   * restamps the request and sends a fresh notice, so a notice that came too late
   * is never left standing (R2-L4).
   */
  private async clearRefusedNotice(row: PayoutRow): Promise<boolean> {
    try {
      const cleared = await this.withdrawModel
        .updateOne(
          {
            _id: row._id,
            status: AWAITING_PAYOUT_DETAILS,
            method: 'bank_transfer',
            payout_correction_expires_at:
              row.payout_correction_expires_at ?? null,
            payout_correction_noticed_at:
              row.payout_correction_noticed_at ?? null,
            payout_correction_requested_at:
              row.payout_correction_requested_at ?? null,
          },
          {
            $unset: {
              payout_correction_noticed_at: '',
              payout_correction_reminded_at: '',
            },
          },
        )
        .exec();
      return cleared.matchedCount === 1;
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: a refused notice could not be cleared (${errorName(error)}).`,
      );
      return false;
    }
  }

  /**
   * Dry run: the same selections, counted over the whole backlog, with nothing
   * written or sent. A request whose member has no email channel is held, so it is
   * left out of stamped, noticed and expired, and it is never refused.
   * `notice_no_channel` is every awaiting request whose member has no channel.
   * `refused` counts only overdue requests that were noticed (R2-L5): one that was
   * never noticed is the retry pass's, not the expiry guard's. `clock_cleared` is
   * the held clocks plus the refused notices the real run would clear.
   */
  private async countOnly(now: Date): Promise<PayoutDetailsExpirySweepResult> {
    const stampFilter = { ...STAMP_FILTER, payout_correction_expires_at: null };
    const retryFilter = {
      ...STAMP_FILTER,
      payout_correction_expires_at: { $ne: null },
      payout_correction_noticed_at: null,
    };
    const dueFilter = {
      ...STAMP_FILTER,
      payout_correction_expires_at: { $lte: now },
    };
    const dueNoticedFilter = {
      ...dueFilter,
      payout_correction_noticed_at: { $ne: null },
    };
    const expireFilter = { ...dueFilter, ...GUARD_PASSES };
    const stamp = await this.count(stampFilter);
    const stampHeld = await this.countNoChannel(stampFilter);
    const retry = await this.count(retryFilter);
    const retryHeld = await this.countNoChannel(retryFilter);
    const due = await this.count(dueNoticedFilter);
    const dueHeld = await this.countNoChannel(dueNoticedFilter);
    const expire = await this.count(expireFilter);
    const expireHeld = await this.countNoChannel(expireFilter);
    const remindFilter = reminderDueFilter(now);
    const remind = await this.count(remindFilter);
    const remindHeld = await this.countNoChannel(remindFilter);
    const stamped = stamp - stampHeld;
    // Overdue, noticed requests that are neither expired nor held are the ones
    // the guard refuses.
    const refused = due - expire - (dueHeld - expireHeld);
    // The held members' clocks a real run would clear (R3-L2).
    const { memberIds } = await this.heldRequests();
    const heldClocks = await this.count({
      ...STAMP_FILTER,
      user_id: { $in: memberIds },
      $or: [
        { payout_correction_expires_at: { $ne: null } },
        { payout_correction_noticed_at: { $ne: null } },
      ],
    });
    return {
      stamped,
      noticed: stamped + (retry - retryHeld),
      notice_failed: 0,
      notice_no_channel: await this.countNoChannel(STAMP_FILTER),
      reminded: remind - remindHeld,
      remind_unsent: 0,
      expired: expire - expireHeld,
      refused,
      clock_cleared: heldClocks + refused,
      blocked: 0,
      skipped: 0,
    };
  }

  /**
   * Requests matching `filter` whose member has no email channel, counted per
   * member in one aggregate and one account read (#3473, option B).
   */
  private async countNoChannel(
    filter: Record<string, unknown>,
  ): Promise<number> {
    const groups = (await this.withdrawModel
      .aggregate([
        { $match: filter },
        { $group: { _id: '$user_id', requests: { $sum: 1 } } },
      ])
      .exec()) as Array<{ _id: Types.ObjectId | null; requests: number }>;
    const byMember = await this.noChannelByMember(
      groups.map((group) => group._id),
    );
    return groups.reduce((total, group) => {
      // A request with no member on file has no account.
      const held = !group._id || byMember.has(String(group._id));
      return held ? total + group.requests : total;
    }, 0);
  }

  /**
   * Why each member has no email channel, keyed by member id. A member with a
   * verified address is absent. One batched lean read of the accounts, decided by
   * the rule the notice dispatch uses (#3473, option B).
   */
  private async noChannelByMember(
    userIds: ReadonlyArray<Types.ObjectId | null | undefined>,
  ): Promise<Map<string, NoChannelOutcome>> {
    const members = new Map<string, Types.ObjectId>();
    for (const userId of userIds) {
      if (userId) members.set(String(userId), userId);
    }
    const reasons = new Map<string, NoChannelOutcome>();
    if (members.size === 0) return reasons;
    const accounts = (await this.userModel
      .find({ _id: { $in: [...members.values()] } })
      .select({ email: 1, email_verified: 1 })
      .lean()
      .exec()) as unknown as AccountFields[];
    const found = new Map<string, AccountFields>(
      accounts.map((account): [string, AccountFields] => [
        String(account._id),
        account,
      ]),
    );
    for (const key of members.keys()) {
      const account = found.get(key);
      if (!account) {
        reasons.set(key, 'no_account');
      } else if (verifiedEmailRecipient(account) === null) {
        reasons.set(key, 'no_verified_email');
      }
    }
    return reasons;
  }

  private count(filter: Record<string, unknown>): Promise<number> {
    return this.withdrawModel.countDocuments(filter).exec();
  }

  private findRows(
    filter: Record<string, unknown>,
    sort: Record<string, 1 | -1>,
    limit = BATCH_LIMIT,
  ): Promise<PayoutRow[]> {
    return this.withdrawModel
      .find(filter)
      .sort(sort)
      .limit(limit)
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
