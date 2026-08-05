/**
 * The instants a quest's provisional-scoring window runs between.
 *
 * `Quest.provisional_scoring` is what switches a quest onto the tracked-pending
 * board — the one that counts pending and yet_to_consume conversions rather than
 * approved-only. Nothing serves it until the config exists AND passes every
 * clause of `QuestProvisionalScoreReadService.allowlisted`, which is strict and
 * silent: one bad instant and the leaderboard falls back to the legacy
 * aggregation without a word.
 *
 * So the window is computed here, in a pure function, and asserted rather than
 * hand-typed into a script argument. Getting `window_end_exclusive_at` and
 * `arrival_grace_end_at` the wrong way round is a plausible slip that produces
 * exactly the silent no-op this module exists to prevent.
 *
 * Asia/Bangkok is UTC+7 year-round — Thailand observes no DST — so the month
 * boundaries are plain arithmetic rather than a timezone library.
 */

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

export const TRACKED_PENDING_POLICY = 'tracked_pending_v1';

export type QuestProvisionalWindow = {
  policy: typeof TRACKED_PENDING_POLICY;
  projection_version: number;
  window_start_at: Date;
  window_end_exclusive_at: Date;
  arrival_grace_end_at: Date;
  state: 'shadow' | 'live';
};

export type QuestProvisionalWindowInput = {
  /** Calendar month in `YYYY-MM`, read as an Asia/Bangkok month. */
  month: string;
  /**
   * Days after the month ends during which a late-arriving conversion still
   * scores to that month. Must land before the rank-payout cron fires at 00:01
   * on the 7th, or prizes are computed from a board still taking arrivals.
   */
  graceDays: number;
  state: 'shadow' | 'live';
  projectionVersion?: number;
};

export function buildQuestProvisionalWindow(
  input: QuestProvisionalWindowInput,
): QuestProvisionalWindow {
  const match = /^(\d{4})-(\d{2})$/.exec(input.month.trim());
  if (!match) {
    throw new Error(`Month must be YYYY-MM, received "${input.month}".`);
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) {
    throw new Error(`Month ${input.month} is not a real calendar month.`);
  }
  if (!Number.isInteger(input.graceDays) || input.graceDays < 1) {
    throw new Error('graceDays must be a positive whole number of days.');
  }

  const windowStartAt = bangkokMidnight(year, monthIndex, 1);
  const windowEndExclusiveAt = bangkokMidnight(year, monthIndex + 1, 1);
  const arrivalGraceEndAt = new Date(
    windowEndExclusiveAt.getTime() + input.graceDays * 24 * 60 * 60 * 1000,
  );

  const projectionVersion = input.projectionVersion ?? 1;
  if (!Number.isInteger(projectionVersion) || projectionVersion < 1) {
    throw new Error('projection_version must be a whole number >= 1.');
  }

  // Mirrors the read service's admission clauses. Unreachable with the
  // arithmetic above, which is the point: if someone later makes these
  // configurable, the failure surfaces here rather than as an empty board.
  if (!(windowStartAt < windowEndExclusiveAt)) {
    throw new Error('window_start_at must precede window_end_exclusive_at.');
  }
  if (!(windowEndExclusiveAt < arrivalGraceEndAt)) {
    throw new Error(
      'arrival_grace_end_at must be strictly after window_end_exclusive_at.',
    );
  }

  return {
    policy: TRACKED_PENDING_POLICY,
    projection_version: projectionVersion,
    window_start_at: windowStartAt,
    window_end_exclusive_at: windowEndExclusiveAt,
    arrival_grace_end_at: arrivalGraceEndAt,
    state: input.state,
  };
}

/**
 * When the rank-payout cron fires for a month: 00:01 on the 7th of the FOLLOWING
 * month, per `@Cron('0 1 0 7 * *')` in withdraw/tasksService.
 *
 * Grace that outlasts the payout means prizes are computed from a board still
 * accepting arrivals — the manifest freezes against one set of standings and the
 * board keeps moving underneath it.
 */
export function rankPayoutFiresAt(month: string): Date {
  const match = /^(\d{4})-(\d{2})$/.exec(month.trim());
  if (!match) throw new Error(`Month must be YYYY-MM, received "${month}".`);
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  return new Date(Date.UTC(year, monthIndex + 1, 7, 0, 1, 0, 0));
}

export function graceOutlastsPayout(
  window: QuestProvisionalWindow,
  month: string,
): boolean {
  return window.arrival_grace_end_at >= rankPayoutFiresAt(month);
}

function bangkokMidnight(year: number, monthIndex: number, day: number): Date {
  return new Date(Date.UTC(year, monthIndex, day) - BANGKOK_UTC_OFFSET_MS);
}
