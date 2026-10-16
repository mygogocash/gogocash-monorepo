/**
 * When a quest's prize is due.
 *
 * ONE date, and the quest's own end is always the base (founder call
 * 2026-09-02). The delay is the time the points need to finish arriving, so
 * the same number answers both "how long does the board keep counting" and
 * "when does the prize pay". For a calendar-month GoGoQuest ending on the 30th
 * with a 7-day delay that lands on the 7th of the following month — the
 * promise the admin screen has always printed.
 *
 * Before this the delay could only WITHHOLD a payment past a fixed monthly
 * run. It could never bring one forward to the day the operator chose, so a
 * quest ending mid-month paid on a date nobody had asked for, and the setting
 * read as a schedule while behaving as a gate.
 *
 * Pure, and deliberately unaware of quest kind or scoring model: a sponsor
 * quest's prize is due by exactly the same rule as the monthly campaign's,
 * counted from its own end.
 */
export type QuestPayoutScheduleInput = {
  end_date?: unknown;
  reward_distribution_mode?: unknown;
  reward_distribution_delay_days?: unknown;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * A year. A delay longer than this is a typo or a unit mix-up, not an
 * intention — and a prize date is not the place to take one on trust.
 */
const MAX_DELAY_DAYS = 365;

function endDate(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Whole days, or nothing.
 *
 * Anything unusable falls back to no delay rather than to a computed date:
 * paying on the quest's own end is the conservative reading, because it is a
 * day the operator did choose.
 */
function delayDays(value: unknown): number | null {
  const days = Number(value);
  if (!Number.isSafeInteger(days) || days < 0) return 0;
  if (days > MAX_DELAY_DAYS) return null;
  return days;
}

export type QuestWinnerSettleInput = QuestPayoutScheduleInput & {
  reward_distribution_scheduled_at?: unknown;
  provisional_scoring?: {
    arrival_grace_end_at?: unknown;
  } | null;
};

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * 09:00 Asia/Bangkok (02:00 UTC) on the Bangkok calendar day `days` after the
 * day the quest ended (#3370). Gives operators 3 hours to review the settled
 * winner list before the noon announcement.
 */
function bangkokMorningSettleAt(end: Date, days: number): Date {
  const endBangkok = new Date(
    end.getTime() - 1 + BANGKOK_UTC_OFFSET_MS,
  );
  return new Date(
    Date.UTC(
      endBangkok.getUTCFullYear(),
      endBangkok.getUTCMonth(),
      endBangkok.getUTCDate() + days,
      2,
      0,
      0,
      0,
    ),
  );
}

/**
 * When the winner list is safe to treat as an answer, and therefore when an
 * operator may pay a rank from that list.
 *
 * This is NOT `questPayoutDueAt`. Automatic payout must stay null for
 * `manual` quests so the cron cannot double-pay. The winners screen still
 * waits for late approvals on those quests — the same 7-day default the
 * admin gate uses — and a stored `reward_distribution_scheduled_at` wins.
 * Never settles before `provisional_scoring.arrival_grace_end_at` (#3501).
 */
export function questWinnerSettleAt(
  quest: QuestWinnerSettleInput,
): Date | null {
  const graceEnd = endDate(quest.provisional_scoring?.arrival_grace_end_at);
  const clampToGrace = (candidate: Date): Date =>
    graceEnd && graceEnd.getTime() > candidate.getTime() ? graceEnd : candidate;

  const scheduled = endDate(quest.reward_distribution_scheduled_at);
  if (scheduled) return clampToGrace(scheduled);

  const end = endDate(quest.end_date);
  if (!end) return null;

  const stored = Number(quest.reward_distribution_delay_days);
  const days =
    Number.isFinite(stored) && Number.isSafeInteger(stored) && stored >= 0
      ? Math.min(stored, MAX_DELAY_DAYS)
      : 7;
  if (days === 0) return clampToGrace(end);
  return clampToGrace(bangkokMorningSettleAt(end, days));
}

export function questPayoutDueAt(quest: QuestPayoutScheduleInput): Date | null {
  const mode = quest.reward_distribution_mode;
  // Paid by hand. A due date here would pay those winners a second time.
  if (mode === 'manual') return null;

  const end = endDate(quest.end_date);
  if (!end) return null;

  // Only `after_days` asks to wait. Absent reads as `campaign_end`, which is
  // every quest that predates the field — they keep the schedule they had.
  if (mode !== 'after_days') return end;

  const days = delayDays(quest.reward_distribution_delay_days);
  if (days === null) return null;
  return new Date(end.getTime() + days * MS_PER_DAY);
}
