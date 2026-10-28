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
  | { kind: 'ok'; ingested: number; droppedNoCurrency?: number }
  | {
      kind: 'failed';
      failedMonths: readonly string[];
      reason?: string;
      droppedNoCurrency?: number;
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
