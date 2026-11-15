/**
 * Partner re-read health decisions (#3110).
 *
 * The nightly (and 12-hourly) read of a partner's orders is the trusted way
 * statuses settle and lost notices are found, so ops must hear when it stops
 * working. Owner thresholds (2 Oct 2026):
 * - alert after 2 failed runs in a row, or
 * - alert after 24 hours in which every successful run found 0 orders.
 *
 * Pure helpers; the stored counters and the email live in
 * `PartnerRereadHealthService`.
 */

export const PARTNER_REREAD_FAILURE_ALERT_AFTER = 2;
export const PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS = 24 * 60 * 60 * 1000;

/** The partners whose re-read health is tracked, by stored key. */
export type PartnerRereadPartner =
  'involve' | 'optimise' | 'accesstrade' | 'impact';

/**
 * One run. A run that threw, or that had a month (or a month lookup) fail, is
 * `failed`; `failedMonths` names the months when there are any. `reason` is a
 * closed cause code (#3111), never free text from a partner. A run that did
 * not start, because its switch is on but its settings are not, is `skipped`:
 * it moves no counter and never alerts. `droppedNoCurrency` counts the Impact
 * Actions a run dropped for a missing currency; a run without one counts 0.
 */
export type PartnerRereadRunOutcome =
  | {
      kind: 'ok';
      ingested: number;
      droppedNoCurrency?: number;
      failedOrders?: readonly string[];
      /** Review of #6559: the orders this run saved, partner ids only. */
      savedOrders?: readonly string[];
    }
  | {
      kind: 'failed';
      failedMonths: readonly string[];
      reason?: string;
      droppedNoCurrency?: number;
      failedOrders?: readonly string[];
      savedOrders?: readonly string[];
    }
  | { kind: 'skipped'; reason: string };

export type PartnerRereadHealthState = {
  consecutiveFailures: number;
  consecutiveZeroRowRuns: number;
  /** When the current 0-order streak began; cleared by any other run. */
  firstZeroRowAt: Date | null;
  lastOutcome: 'ok' | 'failed' | 'skipped' | null;
  /** The closed reason of the last failed or skipped run; null after an ok run. */
  lastReason: string | null;
  /** Actions the last run dropped for a missing currency (Impact); 0 otherwise. */
  droppedNoCurrency: number;
};

export type PartnerRereadHealthAlert =
  | {
      type: 'consecutive_failures';
      consecutiveFailures: number;
      failedMonths: readonly string[];
      reason?: string;
    }
  | {
      type: 'zero_rows';
      consecutiveZeroRowRuns: number;
      zeroRowForMs: number;
    };

export function emptyPartnerRereadHealthState(): PartnerRereadHealthState {
  return {
    consecutiveFailures: 0,
    consecutiveZeroRowRuns: 0,
    firstZeroRowAt: null,
    lastOutcome: null,
    lastReason: null,
    droppedNoCurrency: 0,
  };
}

/** A count that is a finite, positive number; anything else reads as 0. */
function countOf(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Folds one run into the counters and decides whether to alert. Every run at
 * or past a threshold returns an alert; the service sends at most one email
 * per partner per Bangkok day for each kind.
 */
export function advancePartnerRereadHealth(
  previous: PartnerRereadHealthState,
  outcome: PartnerRereadRunOutcome,
  now: Date,
): {
  state: PartnerRereadHealthState;
  alert: PartnerRereadHealthAlert | null;
} {
  if (outcome.kind === 'skipped') {
    return {
      state: {
        ...previous,
        lastOutcome: 'skipped',
        lastReason: outcome.reason,
        droppedNoCurrency: 0,
      },
      alert: null,
    };
  }

  const dropped = countOf(outcome.droppedNoCurrency);
  if (outcome.kind === 'failed') {
    const consecutiveFailures = previous.consecutiveFailures + 1;
    return {
      state: {
        consecutiveFailures,
        consecutiveZeroRowRuns: 0,
        firstZeroRowAt: null,
        lastOutcome: 'failed',
        lastReason: outcome.reason ?? null,
        droppedNoCurrency: dropped,
      },
      alert:
        consecutiveFailures >= PARTNER_REREAD_FAILURE_ALERT_AFTER
          ? {
              type: 'consecutive_failures',
              consecutiveFailures,
              failedMonths: [...outcome.failedMonths],
              ...(outcome.reason ? { reason: outcome.reason } : {}),
            }
          : null,
    };
  }

  const ingested = Number.isFinite(outcome.ingested) ? outcome.ingested : 0;
  if (ingested > 0) {
    return {
      state: {
        consecutiveFailures: 0,
        consecutiveZeroRowRuns: 0,
        firstZeroRowAt: null,
        lastOutcome: 'ok',
        lastReason: null,
        droppedNoCurrency: dropped,
      },
      alert: null,
    };
  }

  const firstZeroRowAt = previous.firstZeroRowAt ?? now;
  const consecutiveZeroRowRuns = previous.consecutiveZeroRowRuns + 1;
  const zeroRowForMs = Math.max(0, now.getTime() - firstZeroRowAt.getTime());
  return {
    state: {
      consecutiveFailures: 0,
      consecutiveZeroRowRuns,
      firstZeroRowAt,
      lastOutcome: 'ok',
      lastReason: null,
      droppedNoCurrency: dropped,
    },
    alert:
      zeroRowForMs >= PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS
        ? { type: 'zero_rows', consecutiveZeroRowRuns, zeroRowForMs }
        : null,
  };
}

/**
 * #6358 Part 2 A4 (A3 review M1): one order whose write keeps failing.
 *
 * The 12-hour pull passes its rows on one by one, so an order whose write
 * fails (a notice held because its cashback lock could not be written, or
 * any other persistent error) no longer stops the rows after it. Each run
 * names the orders that failed (`failedOrders`, partner ids only), and so
 * does the nightly re-read of every partner (#6358 Q3 legacy review and
 * the review of #6550). A run in which an order that has failed on
 * `PARTNER_REREAD_ORDER_ALERT_AFTER` runs or more fails again asks for the
 * email. The email names every kept order at or past that threshold
 * (`stuck`), not only this run's: the pull and the re-read share one email
 * a partner a Bangkok day, and the ops alert keeps the first send of the
 * day, so whichever job asks first names the other job's orders too. A
 * send that failed is retried the next day. An order not
 * seen failing for `PARTNER_REREAD_ORDER_FORGET_AFTER_MS` (longer than two
 * 12-hour pulls) is forgotten, so a later failure starts again at 1. At most
 * `PARTNER_REREAD_ORDERS_KEPT` orders are kept, those failing now first, and
 * among them the ones already counted, so a flood of new failures cannot
 * push out an order that keeps failing.
 */
export const PARTNER_REREAD_ORDER_ALERT_AFTER = 2;
export const PARTNER_REREAD_ORDER_FORGET_AFTER_MS = 36 * 60 * 60 * 1000;
const PARTNER_REREAD_ORDERS_KEPT = 50;

export type FailedOrderStreak = Readonly<{
  /** The partner's id for the order, never a member. */
  conversionId: string;
  /** Runs it failed in, the last within the forget window. */
  runs: number;
  lastFailedAt: Date;
}>;

/**
 * Folds one run's failed orders into the stored ones. `alertFor` lists the
 * kept orders that failed this run and have reached the threshold, each once:
 * when it is not empty, the run asks for the email. `stuck` lists every kept
 * order that has reached the threshold, failing now first: the orders the
 * email names. Every kept order failed within the forget window.
 *
 * Review of #6559: an order this run saved (`savedNow`) has recovered. It is
 * dropped from the kept orders before either list is built, so it is never
 * named as an order that could not be saved, and its stored failure is
 * cleared. An order a run both saved and failed (one re-read that reads it
 * in two months) counts as saved.
 */
export function foldFailedOrders(
  previous: readonly FailedOrderStreak[],
  failedNow: readonly string[],
  now: Date,
  savedNow: readonly string[] = [],
): { streaks: FailedOrderStreak[]; alertFor: string[]; stuck: string[] } {
  const known = new Map<string, FailedOrderStreak>();
  for (const streak of previous) {
    if (
      now.getTime() - streak.lastFailedAt.getTime() <
      PARTNER_REREAD_ORDER_FORGET_AFTER_MS
    ) {
      known.set(streak.conversionId, streak);
    }
  }
  const failed = new Set(failedNow);
  for (const conversionId of failed) {
    const runs = (known.get(conversionId)?.runs ?? 0) + 1;
    known.set(conversionId, { conversionId, runs, lastFailedAt: now });
  }
  for (const conversionId of savedNow) known.delete(conversionId);
  // A stable sort: among the orders failing now, those already counted
  // (inserted first) stay ahead of new ones.
  const streaks = [...known.values()]
    .sort((a, b) => b.lastFailedAt.getTime() - a.lastFailedAt.getTime())
    .slice(0, PARTNER_REREAD_ORDERS_KEPT);
  const stuckStreaks = streaks.filter(
    (streak) => streak.runs >= PARTNER_REREAD_ORDER_ALERT_AFTER,
  );
  const alertFor = stuckStreaks
    .filter((streak) => failed.has(streak.conversionId))
    .map((streak) => streak.conversionId);
  const stuck = stuckStreaks.map((streak) => streak.conversionId);
  return { streaks, alertFor, stuck };
}
