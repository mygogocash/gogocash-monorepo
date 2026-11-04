/**
 * Payout-details expiry (#3473), the pure rules shared by the admin write path
 * and the daily job. No Nest, no Mongo: the decisions here are unit-testable on
 * their own.
 */

/** The switch. Only the literal `1` writes; `dry-run` counts and writes nothing. */
export const PAYOUT_DETAILS_EXPIRY_ENV = 'PAYOUT_DETAILS_EXPIRY_ENABLED';

export type PayoutDetailsExpiryMode = 'off' | 'dry-run' | 'apply';

/**
 * Read on every tick. Anything other than the two exact values is off, so a
 * misspelt or padded value can never write.
 */
export function payoutDetailsExpiryMode(
  raw: string | undefined = process.env[PAYOUT_DETAILS_EXPIRY_ENV],
): PayoutDetailsExpiryMode {
  if (raw === '1') return 'apply';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

/**
 * The window runs 15 days from the notice. The deadline is then moved to the end
 * of that Bangkok day (#3473 M1), so the day the notice states is the last day
 * the member can answer on. Bangkok has no daylight saving, so the window is
 * exactly 15 x 24 h.
 */
export const PAYOUT_CORRECTION_WINDOW_MS = 15 * 24 * 60 * 60 * 1000;

/**
 * A notice may trail its stamp by this much (the time the dispatch takes) and
 * still count as on time for the expiry guard.
 */
export const NOTICE_TOLERANCE_MS = 60 * 1000;

export function payoutDeadlineFrom(at: Date): Date {
  return new Date(at.getTime() + PAYOUT_CORRECTION_WINDOW_MS);
}

/**
 * The clock an admin ask starts. An ask or re-ask clears these fields on the
 * request and on its MyCashback halves, so the next daily tick stamps a fresh
 * deadline, and that deadline gets its own reminder. The job is the only writer
 * of these fields.
 */
export const PAYOUT_CORRECTION_CLOCK_FIELDS = [
  'payout_correction_expires_at',
  'payout_correction_noticed_at',
  'payout_correction_reminded_at',
] as const;

export function payoutCorrectionClockUnset(): Record<
  (typeof PAYOUT_CORRECTION_CLOCK_FIELDS)[number],
  ''
> {
  return {
    payout_correction_expires_at: '',
    payout_correction_noticed_at: '',
    payout_correction_reminded_at: '',
  };
}

/**
 * The day-12 reminder (#3473): a request whose deadline is this close gets one.
 * The deadline is the first instant after the stated last day, so 4 x 24 h before
 * it is the start of the third day before that last day, day 12 of the 15. The
 * reminder goes out on that day's 06:10 run.
 */
export const PAYOUT_CORRECTION_REMINDER_LEAD_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * Adds the clock reset to an update when it is an ask or a re-ask. Every other
 * update comes back unchanged.
 */
export function withPayoutCorrectionClockReset<
  T extends { $set: Record<string, unknown> },
>(update: T, isAsk: boolean): T & { $unset?: Record<string, ''> } {
  return isAsk ? { ...update, $unset: payoutCorrectionClockUnset() } : update;
}

/**
 * The expiry guard. A deadline may end a request only when its notice went out
 * at least 15 days before that deadline, within NOTICE_TOLERANCE_MS. A request
 * with no notice, or with a deadline set closer than that, is refused and left
 * alone.
 */
export function canExpireOnDeadline(row: {
  payout_correction_noticed_at?: Date | null;
  payout_correction_expires_at?: Date | null;
}): boolean {
  const noticedAt = row.payout_correction_noticed_at;
  const expiresAt = row.payout_correction_expires_at;
  if (!noticedAt || !expiresAt) return false;
  return (
    expiresAt.getTime() >=
    noticedAt.getTime() + PAYOUT_CORRECTION_WINDOW_MS - NOTICE_TOLERANCE_MS
  );
}

/**
 * True when a deadline's stamp is older than the tolerance. Such a row would
 * fail the guard once its notice went out, so the job re-stamps it from now and
 * the member gets the full 15 days after the notice.
 */
export function isNoticeLate(expiresAt: Date, now: Date): boolean {
  const stampedAt = expiresAt.getTime() - PAYOUT_CORRECTION_WINDOW_MS;
  return now.getTime() - stampedAt > NOTICE_TOLERANCE_MS;
}
