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
 * `failed`; `failedMonths` names the months when there are any.
 */
export type PartnerRereadRunOutcome =
  | { kind: 'ok'; ingested: number }
  | { kind: 'failed'; failedMonths: readonly string[] };

export type PartnerRereadHealthState = {
  consecutiveFailures: number;
  consecutiveZeroRowRuns: number;
  /** When the current 0-order streak began; cleared by any other run. */
  firstZeroRowAt: Date | null;
  lastOutcome: 'ok' | 'failed' | null;
};

export type PartnerRereadHealthAlert =
  | {
      type: 'consecutive_failures';
      consecutiveFailures: number;
      failedMonths: readonly string[];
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
  };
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
  if (outcome.kind === 'failed') {
    const consecutiveFailures = previous.consecutiveFailures + 1;
    return {
      state: {
        consecutiveFailures,
        consecutiveZeroRowRuns: 0,
        firstZeroRowAt: null,
        lastOutcome: 'failed',
      },
      alert:
        consecutiveFailures >= PARTNER_REREAD_FAILURE_ALERT_AFTER
          ? {
              type: 'consecutive_failures',
              consecutiveFailures,
              failedMonths: [...outcome.failedMonths],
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
    },
    alert:
      zeroRowForMs >= PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS
        ? { type: 'zero_rows', consecutiveZeroRowRuns, zeroRowForMs }
        : null,
  };
}
