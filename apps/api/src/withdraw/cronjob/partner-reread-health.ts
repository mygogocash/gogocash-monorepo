/**
 * Partner re-read health decisions (#3110 / #3127 F3).
 *
 * Alert when the partner API is down (failed run) or returns 0 rows for too
 * long. Pure helpers — persistence and email live in the service layer.
 *
 * Thresholds (owner, 2 Oct 2026):
 * - alert after 2 consecutive failed runs, or
 * - alert after 24 h of consecutive 0-row successful pulls.
 */

export const PARTNER_REREAD_FAILURE_ALERT_AFTER = 2;
export const PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS = 24 * 60 * 60 * 1000;

export type PartnerRereadRunOutcome =
  | { kind: 'ok'; ingested: number }
  | { kind: 'failed'; reason: string }
  | { kind: 'skipped' };

export type PartnerRereadHealthState = {
  consecutiveFailures: number;
  consecutiveZeroRowRuns: number;
  /** When the current zero-row streak began; cleared on a non-zero ok run. */
  firstZeroRowAt: Date | null;
  lastOutcome: 'ok' | 'failed' | 'skipped' | null;
};

export type PartnerRereadHealthAlert =
  | {
      type: 'consecutive_failures';
      consecutiveFailures: number;
      reason: string;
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
 * Fold one run into the health counters and decide whether to alert.
 *
 * A skipped run (kill switch) does not clear or raise counters — it is not a
 * proof the partner is healthy or sick.
 */
export function advancePartnerRereadHealth(
  previous: PartnerRereadHealthState,
  outcome: PartnerRereadRunOutcome,
  now: Date = new Date(),
): {
  state: PartnerRereadHealthState;
  alert: PartnerRereadHealthAlert | null;
} {
  if (outcome.kind === 'skipped') {
    return {
      state: { ...previous, lastOutcome: 'skipped' },
      alert: null,
    };
  }

  if (outcome.kind === 'failed') {
    const consecutiveFailures = previous.consecutiveFailures + 1;
    const state: PartnerRereadHealthState = {
      consecutiveFailures,
      consecutiveZeroRowRuns: 0,
      firstZeroRowAt: null,
      lastOutcome: 'failed',
    };
    const alert: PartnerRereadHealthAlert | null =
      consecutiveFailures >= PARTNER_REREAD_FAILURE_ALERT_AFTER
        ? {
            type: 'consecutive_failures',
            consecutiveFailures,
            reason: outcome.reason,
          }
        : null;
    return { state, alert };
  }

  // ok
  if (outcome.ingested > 0) {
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
  const state: PartnerRereadHealthState = {
    consecutiveFailures: 0,
    consecutiveZeroRowRuns,
    firstZeroRowAt,
    lastOutcome: 'ok',
  };
  const alert: PartnerRereadHealthAlert | null =
    zeroRowForMs >= PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS
      ? {
          type: 'zero_rows',
          consecutiveZeroRowRuns,
          zeroRowForMs,
        }
      : null;
  return { state, alert };
}
