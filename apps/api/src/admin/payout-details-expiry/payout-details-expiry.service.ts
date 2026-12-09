import { Injectable, Logger } from '@nestjs/common';
import type { Types } from 'mongoose';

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
import { bangkokDayKey, nextBangkokDayStart } from 'src/utils/bangkok-day';
import { bankTransferPayoutAmount } from 'src/withdraw/withdraw-dual-payout';
import {
  WithdrawalsBrakeError,
  assertWithdrawalsEnabledForJob,
} from 'src/withdraw/withdraw-gate';
import { withdrawalNotificationInput } from 'src/withdraw/withdraw-notification';
import { PAYOUT_DETAILS_EXPIRED_REJECTION_CODE } from 'src/withdraw/withdraw-rejection-code';
import { AWAITING_PAYOUT_DETAILS } from 'src/withdraw/withdraw-status';

import {
  NOTICE_TOLERANCE_MS,
  PAYOUT_CORRECTION_REMINDER_LEAD_MS,
  PAYOUT_CORRECTION_WINDOW_MS,
  canExpireOnDeadline,
  isNoticeLate,
  payoutDeadlineFrom,
} from './payout-details-expiry';
import {
  type AccountFields,
  type ExpiryWrite,
  PayoutDetailsExpiryBlockedError,
  PayoutDetailsExpiryPort,
  type PayoutRow,
} from './payout-details-expiry.port';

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

interface TickFindings {
  readonly ended: string[];
  readonly undelivered: Array<{
    readonly id: string;
    readonly outcome: UndeliveredOutcome;
  }>;
}

interface HeldRequests {
  readonly total: number;
  readonly byReason: Readonly<Record<NoChannelOutcome, number>>;
  readonly memberIds: readonly Types.ObjectId[];
}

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

const STAMP_FILTER = {
  status: AWAITING_PAYOUT_DETAILS,
  method: 'bank_transfer',
  parent_withdraw_id: null,
};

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

function unheldMembers(held: HeldRequests): Record<string, unknown> {
  return { user_id: { $nin: held.memberIds, $ne: null } };
}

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

function deadlineFor(noticeTime: Date): Date {
  return nextBangkokDayStart(payoutDeadlineFrom(noticeTime));
}

function* untilWithdrawalsBrake<T>(rows: readonly T[]): Generator<T> {
  for (const row of rows) {
    assertWithdrawalsEnabledForJob();
    yield row;
  }
}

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
 * (#3473), and keeps the 15 days honest on the way. Reads and writes run
 * behind {@link PayoutDetailsExpiryPort}.
 */
@Injectable()
export class PayoutDetailsExpiryService {
  private readonly logger = new Logger(PayoutDetailsExpiryService.name);

  constructor(
    private readonly expiryStore: PayoutDetailsExpiryPort,
    private readonly notifications: NotificationService,
    private readonly opsAlerts: OpsAlertService,
  ) {}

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
      if (error instanceof WriteFenceLostError) {
        throw new PayoutDetailsExpiryFenceRefusedError({ ...counts });
      }
      if (error instanceof WithdrawalsBrakeError) {
        throw new PayoutDetailsExpiryBrakeError({ ...counts });
      }
      throw error;
    } finally {
      await this.alertUndelivered(findings, held, now);
      await this.alertEnded(findings.ended, now);
    }
    return counts;
  }

  private async stampPass(
    now: Date,
    counts: Counts,
    findings: TickFindings,
    held: HeldRequests,
  ): Promise<Set<string>> {
    const attempted = new Set<string>();
    const rows = await this.expiryStore.findAwaitingRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: null,
        ...unheldMembers(held),
      },
      { createdAt: 1 },
      BATCH_LIMIT,
    );
    if (rows.length === 0) return attempted;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      const id = String(row._id);
      try {
        const expiresAt = deadlineFor(now);
        const matched = await this.expiryStore.compareAndSetStampDeadline({
          id: row._id,
          requestedAt: row.payout_correction_requested_at ?? null,
          expiresAt,
        });
        if (!matched) {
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
    const rows = await this.expiryStore.findAwaitingRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: { $ne: null },
        payout_correction_noticed_at: null,
        ...unheldMembers(held),
      },
      { payout_correction_expires_at: 1 },
      BATCH_LIMIT,
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      const id = String(row._id);
      if (attempted.has(id)) continue;
      try {
        let expiresAt = row.payout_correction_expires_at as Date;
        if (isNoticeLate(expiresAt, now)) {
          const restarted = deadlineFor(now);
          const matched = await this.expiryStore.compareAndSetRestartDeadline({
            id: row._id,
            previousExpiresAt: expiresAt,
            requestedAt: row.payout_correction_requested_at ?? null,
            restarted,
          });
          if (!matched) {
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

  private async remindPass(
    now: Date,
    counts: Counts,
    held: HeldRequests,
  ): Promise<void> {
    const rows = await this.expiryStore.findAwaitingRows(
      { ...reminderDueFilter(now), ...unheldMembers(held) },
      { payout_correction_expires_at: 1 },
      BATCH_LIMIT,
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      try {
        const expiresAt = row.payout_correction_expires_at as Date;
        const matched = await this.expiryStore.claimReminder({
          id: row._id,
          expiresAt,
          requestedAt: row.payout_correction_requested_at ?? null,
          remindedAt: now,
        });
        if (!matched) {
          counts.skipped += 1;
          continue;
        }
        const status = await this.sendReminder(row, expiresAt, companionTotals);
        if (status === 'sent') counts.reminded += 1;
        else counts.remind_unsent += 1;
      } catch (error) {
        this.logger.error(
          `Payout-details expiry: a reminder could not be claimed (${errorName(error)}).`,
        );
      }
    }
  }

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
    const rows = await this.expiryStore.findAwaitingRows(
      {
        ...STAMP_FILTER,
        payout_correction_expires_at: { $lte: now },
        ...unheldMembers(held),
      },
      { payout_correction_expires_at: 1 },
      BATCH_LIMIT,
    );
    if (rows.length === 0) return;
    const companionTotals = await this.liveCompanionTotals(rows);
    for (const row of untilWithdrawalsBrake(rows)) {
      if (!canExpireOnDeadline(row)) {
        counts.refused += 1;
        this.logger.warn(
          `Payout-details expiry refused request ${String(row._id)}: its notice is not 15 days before its deadline.`,
        );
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
    let fenceCheck = 'not_reached' as 'not_reached' | 'pending' | 'passed';
    try {
      write = await this.expiryStore.expireOneInTransaction({
        id,
        requestedAt,
        expiresAt,
        actorId: PAYOUT_DETAILS_EXPIRY_ACTOR_ID,
        rejectionReason: rejectionReasonFor(requestedAt),
        onFencePending: () => {
          fenceCheck = 'pending';
        },
        onFencePassed: () => {
          fenceCheck = 'passed';
        },
      });
    } catch (error) {
      if (error instanceof WriteFenceLostError) throw error;
      if (error instanceof WithdrawalsBrakeError) throw error;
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
    }

    if (write.kind !== 'expired') return 'skipped';
    findings.ended.push(String(id));
    await this.announceExpired(write.ended, write.companionAmountTotal);
    return 'expired';
  }

  private async commitCheck(
    id: Types.ObjectId,
    expiresAt: Date,
  ): Promise<CommitCheck> {
    let current: PayoutRow | null;
    try {
      current = await this.expiryStore.readWithdrawPrimary(id);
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
          ...(reason === 'outcome_unknown' ? { unconfirmed: 'yes' } : {}),
        },
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: the blocked alert failed (${errorName(error)}).`,
      );
    }
  }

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
      outcome === 'skipped_undeliverable'
    ) {
      counts.notice_no_channel += 1;
    } else {
      counts.notice_failed += 1;
    }
    findings.undelivered.push({ id, outcome: UNDELIVERED_OF[outcome] });
  }

  private async sendDeadlineNotice(
    row: PayoutRow,
    expiresAt: Date,
    companionTotals: ReadonlyMap<string, number>,
  ): Promise<NotificationDispatchStatus> {
    const base = withdrawalNotificationInput(
      'withdrawal.payout_details_requested',
      noticeRecord(row, companionTotals),
    );
    const dueAt = new Date(expiresAt.getTime() - 1).toISOString();
    let status: NotificationDispatchStatus;
    try {
      ({ status } = await this.notifications.dispatch({
        ...base,
        occurrenceId: `${String(row._id)}:${dueAt}`,
        vars: { ...base.vars, dueAt },
      }));
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: a deadline notice threw (${errorName(error)}).`,
      );
      return 'failed';
    }
    if (status !== 'sent') return status;
    try {
      await this.expiryStore.recordDeadlineNoticeSent({
        id: row._id,
        expiresAt,
        requestedAt: row.payout_correction_requested_at ?? null,
        noticedAt: new Date(),
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: a sent deadline notice was not recorded (${errorName(error)}).`,
      );
    }
    return 'sent';
  }

  private async heldRequests(): Promise<HeldRequests> {
    const groups = await this.expiryStore.groupAwaitingByUser(STAMP_FILTER);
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

  private async heldSample(held: HeldRequests): Promise<string[]> {
    try {
      const rows = await this.expiryStore.findAwaitingRows(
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

  private async clearHeldClocks(
    counts: Counts,
    held: HeldRequests,
  ): Promise<void> {
    if (held.memberIds.length === 0) return;
    const rows = await this.expiryStore.findAwaitingRows(
      {
        ...STAMP_FILTER,
        user_id: { $in: held.memberIds },
        $or: [
          { payout_correction_expires_at: { $ne: null } },
          { payout_correction_noticed_at: { $ne: null } },
        ],
      },
      { createdAt: 1 },
      BATCH_LIMIT,
    );
    for (const row of untilWithdrawalsBrake(rows)) {
      try {
        const matched = await this.expiryStore.clearHeldClock({
          id: row._id,
          expiresAt: row.payout_correction_expires_at ?? null,
          noticedAt: row.payout_correction_noticed_at ?? null,
          requestedAt: row.payout_correction_requested_at ?? null,
        });
        if (matched) counts.clock_cleared += 1;
        else counts.skipped += 1;
      } catch (error) {
        this.logger.error(
          `Payout-details expiry: a held request's clock could not be cleared (${errorName(error)}).`,
        );
      }
    }
  }

  private async clearRefusedNotice(row: PayoutRow): Promise<boolean> {
    try {
      return await this.expiryStore.clearRefusedNotice({
        id: row._id,
        expiresAt: row.payout_correction_expires_at ?? null,
        noticedAt: row.payout_correction_noticed_at ?? null,
        requestedAt: row.payout_correction_requested_at ?? null,
      });
    } catch (error) {
      this.logger.error(
        `Payout-details expiry: a refused notice could not be cleared (${errorName(error)}).`,
      );
      return false;
    }
  }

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
    const stamp = await this.expiryStore.countAwaitingRows(stampFilter);
    const stampHeld = await this.countNoChannel(stampFilter);
    const retry = await this.expiryStore.countAwaitingRows(retryFilter);
    const retryHeld = await this.countNoChannel(retryFilter);
    const due = await this.expiryStore.countAwaitingRows(dueNoticedFilter);
    const dueHeld = await this.countNoChannel(dueNoticedFilter);
    const expire = await this.expiryStore.countAwaitingRows(expireFilter);
    const expireHeld = await this.countNoChannel(expireFilter);
    const remindFilter = reminderDueFilter(now);
    const remind = await this.expiryStore.countAwaitingRows(remindFilter);
    const remindHeld = await this.countNoChannel(remindFilter);
    const stamped = stamp - stampHeld;
    const refused = due - expire - (dueHeld - expireHeld);
    const { memberIds } = await this.heldRequests();
    const heldClocks = await this.expiryStore.countAwaitingRows({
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

  private async countNoChannel(
    filter: Record<string, unknown>,
  ): Promise<number> {
    const groups = await this.expiryStore.groupAwaitingByUser(filter);
    const byMember = await this.noChannelByMember(
      groups.map((group) => group._id),
    );
    return groups.reduce((total, group) => {
      const held = !group._id || byMember.has(String(group._id));
      return held ? total + group.requests : total;
    }, 0);
  }

  private async noChannelByMember(
    userIds: ReadonlyArray<Types.ObjectId | null | undefined>,
  ): Promise<Map<string, NoChannelOutcome>> {
    const members = new Map<string, Types.ObjectId>();
    for (const userId of userIds) {
      if (userId) members.set(String(userId), userId);
    }
    const reasons = new Map<string, NoChannelOutcome>();
    if (members.size === 0) return reasons;
    const accounts: AccountFields[] = await this.expiryStore.findAccountsByIds([
      ...members.values(),
    ]);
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

  private async liveCompanionTotals(
    rows: readonly PayoutRow[],
  ): Promise<Map<string, number>> {
    const totals = new Map<string, number>();
    if (rows.length === 0) return totals;
    const companions = await this.expiryStore.findLiveCompanions(
      rows.map((row) => row._id),
    );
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
