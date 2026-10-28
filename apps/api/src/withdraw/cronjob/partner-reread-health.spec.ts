import {
  PARTNER_REREAD_FAILURE_ALERT_AFTER,
  PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS,
  advancePartnerRereadHealth,
  emptyPartnerRereadHealthState,
} from './partner-reread-health';

/**
 * #3110, the owner's thresholds (2 Oct 2026): alert after 2 failed runs in a
 * row, or after 24 hours in which every successful read found 0 orders.
 */
describe('partner-reread-health (#3110)', () => {
  const t0 = new Date('2026-10-20T20:30:00.000Z');
  const HOUR = 60 * 60 * 1000;

  it('pins the owner thresholds', () => {
    expect(PARTNER_REREAD_FAILURE_ALERT_AFTER).toBe(2);
    expect(PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS).toBe(24 * HOUR);
  });

  it('does not alert on the first failed run', () => {
    const { state, alert } = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', failedMonths: ['2026-01'] },
      t0,
    );
    expect(state).toMatchObject({
      consecutiveFailures: 1,
      lastOutcome: 'failed',
    });
    expect(alert).toBeNull();
  });

  it('alerts on the second failed run in a row, and on every one after it', () => {
    const first = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', failedMonths: [] },
      t0,
    );
    const second = advancePartnerRereadHealth(
      first.state,
      { kind: 'failed', failedMonths: ['2026-08'] },
      new Date(t0.getTime() + 12 * HOUR),
    );
    expect(second.alert).toEqual({
      type: 'consecutive_failures',
      consecutiveFailures: 2,
      failedMonths: ['2026-08'],
    });
    const third = advancePartnerRereadHealth(
      second.state,
      { kind: 'failed', failedMonths: [] },
      new Date(t0.getTime() + 24 * HOUR),
    );
    expect(third.alert).toMatchObject({
      type: 'consecutive_failures',
      consecutiveFailures: 3,
    });
  });

  it('clears the failure streak on a successful read', () => {
    const failed = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', failedMonths: [] },
      t0,
    );
    const ok = advancePartnerRereadHealth(
      failed.state,
      { kind: 'ok', ingested: 12 },
      t0,
    );
    expect(ok.state.consecutiveFailures).toBe(0);
    expect(ok.alert).toBeNull();
  });

  it('does not alert on 0 orders until 24 hours of 0 have passed', () => {
    const first = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'ok', ingested: 0 },
      t0,
    );
    expect(first.state).toMatchObject({
      consecutiveZeroRowRuns: 1,
      firstZeroRowAt: t0,
    });
    expect(first.alert).toBeNull();

    const halfDay = advancePartnerRereadHealth(
      first.state,
      { kind: 'ok', ingested: 0 },
      new Date(t0.getTime() + 12 * HOUR),
    );
    expect(halfDay.alert).toBeNull();

    const fullDay = advancePartnerRereadHealth(
      halfDay.state,
      { kind: 'ok', ingested: 0 },
      new Date(t0.getTime() + 24 * HOUR),
    );
    expect(fullDay.alert).toEqual({
      type: 'zero_rows',
      consecutiveZeroRowRuns: 3,
      zeroRowForMs: 24 * HOUR,
    });
  });

  it('clears the 0-order streak when orders come back', () => {
    const zero = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'ok', ingested: 0 },
      t0,
    );
    const ok = advancePartnerRereadHealth(
      zero.state,
      { kind: 'ok', ingested: 3 },
      t0,
    );
    expect(ok.state).toMatchObject({
      consecutiveZeroRowRuns: 0,
      firstZeroRowAt: null,
    });
  });

  it('a failed run ends a 0-order streak, so the two alerts never double up', () => {
    const zero = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'ok', ingested: 0 },
      t0,
    );
    const failed = advancePartnerRereadHealth(
      zero.state,
      { kind: 'failed', failedMonths: [] },
      new Date(t0.getTime() + 25 * HOUR),
    );
    expect(failed.state).toMatchObject({
      consecutiveZeroRowRuns: 0,
      firstZeroRowAt: null,
    });
    expect(failed.alert).toBeNull();
  });

  it('treats a negative or non-finite count as 0 orders', () => {
    for (const ingested of [-1, Number.NaN]) {
      const { state } = advancePartnerRereadHealth(
        emptyPartnerRereadHealthState(),
        { kind: 'ok', ingested },
        t0,
      );
      expect(state.consecutiveZeroRowRuns).toBe(1);
    }
  });

  it('a skipped run keeps the counters, records its reason, and never alerts', () => {
    const failed = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', failedMonths: [] },
      t0,
    );

    const skipped = advancePartnerRereadHealth(
      failed.state,
      { kind: 'skipped', reason: 'switch_on_gate_or_credentials_missing' },
      new Date(t0.getTime() + 12 * HOUR),
    );

    expect(skipped.state).toMatchObject({
      consecutiveFailures: 1,
      consecutiveZeroRowRuns: 0,
      lastOutcome: 'skipped',
      lastReason: 'switch_on_gate_or_credentials_missing',
    });
    expect(skipped.alert).toBeNull();
  });

  it('carries the closed reason of a failed run into the alert and the state', () => {
    const first = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      {
        kind: 'failed',
        failedMonths: [],
        reason: 'IMPACT_UPSTREAM_ERROR upstream_status=403',
      },
      t0,
    );

    const second = advancePartnerRereadHealth(
      first.state,
      {
        kind: 'failed',
        failedMonths: ['2026-08'],
        reason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
      },
      new Date(t0.getTime() + 12 * HOUR),
    );

    expect(second.alert).toEqual({
      type: 'consecutive_failures',
      consecutiveFailures: 2,
      failedMonths: ['2026-08'],
      reason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
    });
    expect(second.state).toMatchObject({
      lastReason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
    });
  });

  it('records how many Actions the run dropped for a missing currency, and 0 for a run that dropped none', () => {
    const counted = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'ok', ingested: 3, droppedNoCurrency: 2 },
      t0,
    );
    expect(counted.state).toMatchObject({ droppedNoCurrency: 2 });

    const next = advancePartnerRereadHealth(
      counted.state,
      { kind: 'ok', ingested: 3 },
      t0,
    );
    expect(next.state).toMatchObject({ droppedNoCurrency: 0 });

    const skipped = advancePartnerRereadHealth(
      counted.state,
      { kind: 'skipped', reason: 'switch_on_gate_or_credentials_missing' },
      t0,
    );
    expect(skipped.state).toMatchObject({ droppedNoCurrency: 0 });
  });
});
