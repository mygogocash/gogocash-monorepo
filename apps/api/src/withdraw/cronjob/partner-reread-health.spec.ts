import {
  PARTNER_REREAD_FAILURE_ALERT_AFTER,
  PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS,
  advancePartnerRereadHealth,
  emptyPartnerRereadHealthState,
} from './partner-reread-health';

describe('partner-reread-health (#3110)', () => {
  const t0 = new Date('2026-10-07T03:30:00.000Z');

  it('does not alert on the first failed run', () => {
    const { state, alert } = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', reason: 'Involve timeout' },
      t0,
    );
    expect(state.consecutiveFailures).toBe(1);
    expect(alert).toBeNull();
  });

  it('alerts after two consecutive failed runs', () => {
    expect(PARTNER_REREAD_FAILURE_ALERT_AFTER).toBe(2);
    const first = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', reason: 'Involve 502' },
      t0,
    );
    const second = advancePartnerRereadHealth(
      first.state,
      { kind: 'failed', reason: 'Involve 502' },
      new Date(t0.getTime() + 12 * 60 * 60 * 1000),
    );
    expect(second.state.consecutiveFailures).toBe(2);
    expect(second.alert).toEqual({
      type: 'consecutive_failures',
      consecutiveFailures: 2,
      reason: 'Involve 502',
    });
  });

  it('clears failure streak on a successful non-zero pull', () => {
    const failed = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', reason: 'down' },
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

  it('does not alert on a single 0-row run', () => {
    const { state, alert } = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'ok', ingested: 0 },
      t0,
    );
    expect(state.consecutiveZeroRowRuns).toBe(1);
    expect(state.firstZeroRowAt).toEqual(t0);
    expect(alert).toBeNull();
  });

  it('alerts after 24 h of consecutive 0-row runs', () => {
    expect(PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS).toBe(24 * 60 * 60 * 1000);
    const first = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'ok', ingested: 0 },
      t0,
    );
    const later = new Date(
      t0.getTime() + PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS,
    );
    const second = advancePartnerRereadHealth(
      first.state,
      { kind: 'ok', ingested: 0 },
      later,
    );
    expect(second.alert).toEqual({
      type: 'zero_rows',
      consecutiveZeroRowRuns: 2,
      zeroRowForMs: PARTNER_REREAD_ZERO_ROW_ALERT_AFTER_MS,
    });
  });

  it('clears the zero-row streak when rows return', () => {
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
    expect(ok.state.consecutiveZeroRowRuns).toBe(0);
    expect(ok.state.firstZeroRowAt).toBeNull();
  });

  it('ignores skipped runs for counters', () => {
    const failed = advancePartnerRereadHealth(
      emptyPartnerRereadHealthState(),
      { kind: 'failed', reason: 'x' },
      t0,
    );
    const skipped = advancePartnerRereadHealth(
      failed.state,
      { kind: 'skipped' },
      t0,
    );
    expect(skipped.state.consecutiveFailures).toBe(1);
    expect(skipped.alert).toBeNull();
  });
});
