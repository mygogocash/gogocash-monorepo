import {
  marketAvailabilityFromEnv,
  parseMarketAvailabilityBackfillOptions,
  planMarketAvailabilityBackfill,
} from '../../scripts/backfill-market-availability';

/**
 * The backfill that has to run before the withdraw gate reads Mongo.
 *
 * An empty `market_availability` collection resolves to "only the home market
 * is open", so switching consumers onto the database without seeding would
 * close every market env currently has open. These cases pin the two things
 * that make that safe: the env reader must agree with what production actually
 * enforces, and the planner must never overwrite a recorded decision.
 */
describe('parseMarketAvailabilityBackfillOptions', () => {
  it('defaults to a dry run — this script decides which markets are open', () => {
    expect(parseMarketAvailabilityBackfillOptions([]).apply).toBe(false);
  });

  it('applies only when asked', () => {
    expect(parseMarketAvailabilityBackfillOptions(['--apply']).apply).toBe(
      true,
    );
  });

  it('lets --dry-run beat --apply, because ambiguity must not write', () => {
    expect(
      parseMarketAvailabilityBackfillOptions(['--apply', '--dry-run']).apply,
    ).toBe(false);
  });
});

describe('marketAvailabilityFromEnv', () => {
  it('opens only the home market when LAUNCHED_MARKETS is unset', () => {
    const states = marketAvailabilityFromEnv({});
    expect(states.find((s) => s.market === 'TH')?.launched).toBe(true);
    expect(states.find((s) => s.market === 'VN')?.launched).toBe(false);
    expect(states.find((s) => s.market === 'PH')?.launched).toBe(false);
  });

  it('reads the launch allowlist through the production parser', () => {
    const states = marketAvailabilityFromEnv({
      LAUNCHED_MARKETS: 'TH,VN,PH',
    });
    expect(states.filter((s) => s.launched).map((s) => s.market)).toEqual([
      'TH',
      'VN',
      'PH',
    ]);
    expect(states.find((s) => s.market === 'LA')?.launched).toBe(false);
  });

  it('leaves withdrawals running where no brake is set', () => {
    const states = marketAvailabilityFromEnv({ LAUNCHED_MARKETS: 'TH,PH' });
    expect(states.find((s) => s.market === 'PH')?.withdrawals_enabled).toBe(
      true,
    );
  });

  it('reads a brake only from the literal string false', () => {
    const paused = marketAvailabilityFromEnv({
      WITHDRAWAL_REQUESTS_ENABLED_PH: 'false',
    });
    expect(paused.find((s) => s.market === 'PH')?.withdrawals_enabled).toBe(
      false,
    );

    // The trap this pins: withdraw-gate.ts:96 compares against 'false', so
    // these values leave payouts RUNNING. A truthiness check here would have
    // seeded a brake nobody configured.
    for (const value of ['0', 'FALSE', 'no', '']) {
      const states = marketAvailabilityFromEnv({
        WITHDRAWAL_REQUESTS_ENABLED_PH: value,
      });
      expect(states.find((s) => s.market === 'PH')?.withdrawals_enabled).toBe(
        true,
      );
    }
  });
});

describe('planMarketAvailabilityBackfill', () => {
  const envStates = [
    { market: 'TH', launched: true, withdrawals_enabled: true },
    { market: 'VN', launched: true, withdrawals_enabled: false },
    { market: 'PH', launched: true, withdrawals_enabled: false },
    { market: 'LA', launched: false, withdrawals_enabled: true },
  ];

  it('inserts every market when nothing is recorded', () => {
    const plan = planMarketAvailabilityBackfill(envStates, []);
    expect(plan.insert.map((s) => s.market)).toEqual(['TH', 'VN', 'PH', 'LA']);
    expect(plan.skipped).toEqual([]);
    expect(plan.drift).toEqual([]);
  });

  it('never overwrites a recorded decision', () => {
    const plan = planMarketAvailabilityBackfill(envStates, [
      { market: 'PH', launched: true, withdrawals_enabled: false },
    ]);
    expect(plan.insert.map((s) => s.market)).not.toContain('PH');
    expect(plan.skipped).toContain('PH');
    expect(plan.drift).toEqual([]);
  });

  it('reports zero inserts on a re-run, so it is idempotent', () => {
    const recorded = envStates.map((s) => ({ ...s }));
    const plan = planMarketAvailabilityBackfill(envStates, recorded);
    expect(plan.insert).toEqual([]);
    expect(plan.drift).toEqual([]);
  });

  it('flags a recorded row that disagrees with the environment', () => {
    // The pre-cutover check: someone released PH's brake in the panel while env
    // still pauses it. Switching consumers now would change behaviour.
    const plan = planMarketAvailabilityBackfill(envStates, [
      { market: 'PH', launched: true, withdrawals_enabled: true },
    ]);
    expect(plan.drift).toEqual([
      {
        market: 'PH',
        recorded: { launched: true, withdrawals_enabled: true },
        env: { launched: true, withdrawals_enabled: false },
      },
    ]);
  });

  it('judges a partially recorded row on the state it actually produces', () => {
    // No withdrawals_enabled field means RUNNING, so this row disagrees with an
    // env that pauses VN — even though the field is simply absent.
    const plan = planMarketAvailabilityBackfill(envStates, [
      { market: 'VN', launched: true },
    ]);
    expect(plan.drift.map((d) => d.market)).toEqual(['VN']);
    expect(plan.drift[0].recorded.withdrawals_enabled).toBe(true);
  });

  it('treats an absent launched flag as closed except for the home market', () => {
    const plan = planMarketAvailabilityBackfill(envStates, [
      { market: 'TH', withdrawals_enabled: true },
      { market: 'LA', withdrawals_enabled: true },
    ]);
    // TH defaults launched, matching env; LA defaults closed, also matching.
    expect(plan.drift).toEqual([]);
  });

  it('matches recorded rows case-insensitively', () => {
    const plan = planMarketAvailabilityBackfill(envStates, [
      { market: 'ph', launched: true, withdrawals_enabled: false },
    ]);
    expect(plan.skipped).toContain('PH');
    expect(plan.insert.map((s) => s.market)).not.toContain('PH');
  });
});
