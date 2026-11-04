import {
  bangkokCalendarDate,
  countThaiBankOpenDaysAfter,
} from 'src/ops-alert/thai-bank-calendar';
import {
  AWAITING_PAYOUT_DETAILS,
  canonicalWithdrawStatus,
} from './withdraw-status';

/**
 * The 3-working-day payout clock pauses while a withdrawal waits in
 * `awaiting_payout_details` for the member's corrected bank details (#3113,
 * owner decision 2 Oct 2026). Time there does not count, however the wait
 * ends: the member's fix, an admin taking the ask back, or a rejection.
 *
 * Two fields carry the pause, written in the same update as the status change
 * that starts or ends it:
 *  - `sla_paused_at`: when the row began waiting; null once it stopped;
 *  - `sla_paused_bank_days`: Thai bank working days spent waiting, summed
 *    over every wait that has ended.
 *
 * Days are Bangkok bank-open days after the day a wait began, up to and
 * including the day it ended: the unit the promise is counted in. A wait that
 * begins and ends on the same day adds nothing. The main row carries the
 * clock; a MyCashback half has none.
 */

/** The SLA fields a status change may add to its update. */
export interface WithdrawSlaPauseFields {
  sla_paused_at?: Date | null;
  sla_paused_bank_days?: number;
}

/** What the clock reads from a stored withdrawal, lean or hydrated. */
export interface WithdrawSlaPauseRow {
  sla_paused_at?: unknown;
  sla_paused_bank_days?: unknown;
  payout_correction_requested_at?: unknown;
  payout_correction_corrected_at?: unknown;
}

function readDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? parsed : null;
  }
  return null;
}

/** The stored count, or null when the row has none to give. */
function storedPausedDays(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function bankDaysBetween(from: Date, to: Date): number {
  return countThaiBankOpenDaysAfter(
    bangkokCalendarDate(from),
    bangkokCalendarDate(to),
  );
}

/**
 * The SLA fields for the update that moves a withdrawal from
 * `previousStatus` to `nextStatus`. The pause starts on the way into
 * `awaiting_payout_details` and ends, with its days added, on the way out.
 * Empty for every other move. Never throws: an unreadable date counts as no
 * pause, so an email can come early but never late.
 */
export function withdrawSlaPauseFields(input: {
  previousStatus: unknown;
  nextStatus: unknown;
  row: WithdrawSlaPauseRow;
  now: Date;
}): WithdrawSlaPauseFields {
  const previous = canonicalWithdrawStatus(input.previousStatus);
  const next = canonicalWithdrawStatus(input.nextStatus);
  // A second ask on a row already waiting keeps the first pause date.
  if (previous === next) return {};
  if (next === AWAITING_PAYOUT_DETAILS) return { sla_paused_at: input.now };
  if (previous !== AWAITING_PAYOUT_DETAILS) return {};
  // A row that began waiting before #3113 has no pause date: its ask is
  // when the wait began.
  const began =
    readDate(input.row.sla_paused_at) ??
    readDate(input.row.payout_correction_requested_at);
  return {
    sla_paused_at: null,
    sla_paused_bank_days:
      (storedPausedDays(input.row.sla_paused_bank_days) ?? 0) +
      (began ? bankDaysBetween(began, input.now) : 0),
  };
}

/**
 * Bank working days a pending withdrawal spent waiting, for the reminder. A
 * row with no stored count has not finished a wait since #3113: its last ask
 * and fix give the one wait that can still be read (a fix dated before the
 * ask counts nothing), and anything else counts as no wait.
 */
export function withdrawSlaPausedBankDays(row: WithdrawSlaPauseRow): number {
  const stored = storedPausedDays(row.sla_paused_bank_days);
  if (stored !== null) return stored;
  const asked = readDate(row.payout_correction_requested_at);
  const fixed = readDate(row.payout_correction_corrected_at);
  return asked && fixed ? bankDaysBetween(asked, fixed) : 0;
}
