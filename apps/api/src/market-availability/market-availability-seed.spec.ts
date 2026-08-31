import {
  HOME_MARKET,
  ISO3166_ALPHA2_CODES,
  resolveMarketAvailability,
  isMarketWithdrawalEnabled,
} from '@gogocash/contracts';

import {
  MALFORMED_DENYLIST_MESSAGE,
  buildMarketAvailabilitySeedPlan,
  parseDenylist,
  parseSeedOptions,
} from '../../scripts/seed-market-availability';

/**
 * The global-launch seed for `market_availability` (#2188).
 *
 * It opens account placement in every registered country while leaving payouts
 * paused. These cases pin the three properties that keep it from becoming a
 * payout incident: every row pauses payouts explicitly, sanctioned countries
 * stay closed with a reason, and the home market is never rewritten.
 */

const denylist = () => new Map([['KP', 'OFAC comprehensive sanctions']]);

describe('buildMarketAvailabilitySeedPlan', () => {
  it('given a launched country > then it pauses payouts explicitly', () => {
    const rows = buildMarketAvailabilitySeedPlan(['FR'], denylist());
    expect(rows).toEqual([
      { market: 'FR', launched: true, withdrawals_enabled: false },
    ]);
  });

  it('given any country > then withdrawals_enabled is always false', () => {
    const rows = buildMarketAvailabilitySeedPlan(
      ISO3166_ALPHA2_CODES,
      denylist(),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.withdrawals_enabled === false)).toBe(true);
  });

  it('given the resolved seed > then no market may pay out', () => {
    // The defect this seed guards against: launched rows with an absent brake
    // resolve to payouts RUNNING. Resolve the whole plan and confirm the gate
    // refuses every market.
    const rows = buildMarketAvailabilitySeedPlan(
      ISO3166_ALPHA2_CODES,
      denylist(),
    );
    const availability = resolveMarketAvailability(rows);
    const open = Object.keys(availability).filter(
      (market) =>
        market !== HOME_MARKET &&
        isMarketWithdrawalEnabled(availability, market),
    );
    expect(open).toEqual([]);
  });

  it('given a denylisted country > then it is held closed with its reason', () => {
    const rows = buildMarketAvailabilitySeedPlan(['KP'], denylist());
    expect(rows).toEqual([
      {
        market: 'KP',
        launched: false,
        withdrawals_enabled: false,
        hold_reason: 'OFAC comprehensive sanctions',
      },
    ]);
  });

  it('given the home market > then it is never seeded', () => {
    const rows = buildMarketAvailabilitySeedPlan(
      [HOME_MARKET, 'FR'],
      denylist(),
    );
    expect(rows.map((row) => row.market)).toEqual(['FR']);
  });
});

describe('parseDenylist', () => {
  it('given an empty list > then no country is held', () => {
    expect(parseDenylist({ entries: [] }).size).toBe(0);
  });

  it('given an entry with no reason > then the parse refuses', () => {
    expect(() => parseDenylist({ entries: [{ iso2: 'KP' }] })).toThrow(
      MALFORMED_DENYLIST_MESSAGE,
    );
  });

  it('given one valid hold and one reason-less hold > then the parse refuses', () => {
    // Dropping IR here would seed it launched:true while KP is held.
    expect(() =>
      parseDenylist({
        entries: [
          { iso2: 'KP', reason: 'OFAC comprehensive sanctions' },
          { iso2: 'IR' },
        ],
      }),
    ).toThrow(MALFORMED_DENYLIST_MESSAGE);
  });

  it('given lowercase or padded codes > then they canonicalise to ISO-2', () => {
    const map = parseDenylist({ entries: [{ iso2: ' kp ', reason: 'held' }] });
    expect(map.get('KP')).toBe('held');
  });
});

describe('parseSeedOptions', () => {
  it('given --apply --confirm > then it applies', () => {
    expect(parseSeedOptions(['--apply', '--confirm'])).toEqual({
      apply: true,
      confirm: true,
    });
  });

  it('given both --dry-run and --apply > then dry-run wins', () => {
    expect(parseSeedOptions(['--apply', '--dry-run', '--confirm']).apply).toBe(
      false,
    );
  });

  it('given no flags > then it defaults to a dry run', () => {
    expect(parseSeedOptions([])).toEqual({ apply: false, confirm: false });
  });
});
