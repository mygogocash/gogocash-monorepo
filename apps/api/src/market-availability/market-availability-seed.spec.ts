import {
  HOME_MARKET,
  ISO3166_ALPHA2_CODES,
  resolveMarketAvailability,
  isMarketWithdrawalEnabled,
} from '@gogocash/contracts';

import {
  INVALID_DENYLIST_CADENCE_MESSAGE,
  INVALID_DENYLIST_REVIEW_DATE_MESSAGE,
  MALFORMED_DENYLIST_MESSAGE,
  MISSING_DENYLIST_OWNER_MESSAGE,
  STALE_DENYLIST_MESSAGE,
  buildMarketAvailabilitySeedPlan,
  composeHoldReason,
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
 *
 * Every fixture below uses the deliberately fictional code `ZZ` and placeholder
 * legal text. No test here asserts anything about a real jurisdiction: counsel
 * owns the list content, and a fixture that read like a real sanctions claim
 * would be one.
 */

const HOLD = { reason: 'placeholder hold', legalBasis: 'placeholder basis' };

const denylist = () => new Map([['ZZ', HOLD]]);

/** A review date `daysAgo` before `now`, as the file's YYYY-MM-DD string. */
const reviewedDaysAgo = (now: Date, daysAgo: number): string =>
  new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);

// Midnight UTC so `reviewedDaysAgo(NOW, cadence)` lands the review deadline
// exactly on `NOW`, making the boundary case an exact equality rather than an
// approximation.
const NOW = new Date('2026-06-15T00:00:00.000Z');

const governed = (overrides: Record<string, unknown> = {}) => ({
  owner: 'counsel@example.test',
  review_cadence_days: 90,
  last_reviewed_at: reviewedDaysAgo(NOW, 1),
  entries: [{ iso2: 'ZZ', legal_basis: 'placeholder basis', reason: 'held' }],
  ...overrides,
});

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
    const rows = buildMarketAvailabilitySeedPlan(['ZZ'], denylist());
    expect(rows).toEqual([
      {
        market: 'ZZ',
        launched: false,
        withdrawals_enabled: false,
        hold_reason: 'placeholder hold — basis: placeholder basis',
      },
    ]);
  });

  it('given a denylisted country > then the auditor sees the legal basis', () => {
    // `hold_reason` is the only free-form field the admin panel renders
    // (`provenance()`), so the basis has to travel inside it or the operator
    // asking "why is this market closed?" never sees the authority for it.
    const [row] = buildMarketAvailabilitySeedPlan(['ZZ'], denylist());
    expect(row.hold_reason).toContain(HOLD.reason);
    expect(row.hold_reason).toContain(HOLD.legalBasis);
    expect(composeHoldReason(HOLD)).toBe(row.hold_reason);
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
    expect(parseDenylist({ entries: [] }, NOW).size).toBe(0);
  });

  it('given an empty list with blank metadata > then the empty path wins', () => {
    // The real checked-in file's shape. Metadata is NOT validated here on
    // purpose: while the list is unauthored, `main` must report the actionable
    // "author the list first" error, not a confusing "owner missing".
    expect(() =>
      parseDenylist(
        {
          owner: '',
          review_cadence_days: 90,
          last_reviewed_at: '',
          entries: [],
        },
        NOW,
      ),
    ).not.toThrow();
  });

  it('given absent entries > then no country is held', () => {
    expect(parseDenylist({}, NOW).size).toBe(0);
  });

  it('given entries with no owner > then the parse refuses', () => {
    expect(() => parseDenylist(governed({ owner: '  ' }), NOW)).toThrow(
      MISSING_DENYLIST_OWNER_MESSAGE,
    );
    expect(() => parseDenylist(governed({ owner: undefined }), NOW)).toThrow(
      MISSING_DENYLIST_OWNER_MESSAGE,
    );
  });

  it.each([
    ['absent', undefined],
    ['zero', 0],
    ['negative', -30],
    ['fractional', 90.5],
    ['a string', '90'],
  ])('given a %s review cadence > then the parse refuses', (_label, value) => {
    expect(() =>
      parseDenylist(governed({ review_cadence_days: value }), NOW),
    ).toThrow(INVALID_DENYLIST_CADENCE_MESSAGE);
  });

  it.each([
    ['absent', undefined],
    ['malformed', '15/06/2026'],
    ['not a calendar day', '2026-02-31'],
    ['future', '2026-06-16'],
  ])('given a %s review date > then the parse refuses', (_label, value) => {
    expect(() =>
      parseDenylist(governed({ last_reviewed_at: value }), NOW),
    ).toThrow(INVALID_DENYLIST_REVIEW_DATE_MESSAGE);
  });

  it('given a list reviewed exactly at the cadence boundary > then it parses', () => {
    const map = parseDenylist(
      governed({ last_reviewed_at: reviewedDaysAgo(NOW, 90) }),
      NOW,
    );
    expect(map.get('ZZ')).toEqual({
      reason: 'held',
      legalBasis: 'placeholder basis',
    });
  });

  it('given a list one day past its cadence > then the parse refuses', () => {
    // Hard refuse, no override flag: a stale hold list is an unreviewed legal
    // claim, so it is treated exactly as the empty list is.
    expect(() =>
      parseDenylist(
        governed({ last_reviewed_at: reviewedDaysAgo(NOW, 91) }),
        NOW,
      ),
    ).toThrow(STALE_DENYLIST_MESSAGE);
  });

  it('given an entry with no legal basis > then the parse refuses', () => {
    expect(() =>
      parseDenylist(
        governed({ entries: [{ iso2: 'ZZ', reason: 'held' }] }),
        NOW,
      ),
    ).toThrow(MALFORMED_DENYLIST_MESSAGE);
  });

  it('given an entry with no reason > then the parse refuses', () => {
    expect(() =>
      parseDenylist(
        governed({
          entries: [{ iso2: 'ZZ', legal_basis: 'placeholder basis' }],
        }),
        NOW,
      ),
    ).toThrow(MALFORMED_DENYLIST_MESSAGE);
  });

  it('given one valid hold and one incomplete hold > then the parse refuses', () => {
    // Dropping ZY here would seed it launched:true while ZZ is held.
    expect(() =>
      parseDenylist(
        governed({
          entries: [
            { iso2: 'ZZ', legal_basis: 'placeholder basis', reason: 'held' },
            { iso2: 'ZY' },
          ],
        }),
        NOW,
      ),
    ).toThrow(MALFORMED_DENYLIST_MESSAGE);
  });

  it('given a fully governed list > then every hold carries its basis', () => {
    const map = parseDenylist(governed(), NOW);
    expect(map.size).toBe(1);
    const hold = map.get('ZZ');
    expect(composeHoldReason(hold!)).toBe('held — basis: placeholder basis');
  });

  it('given lowercase or padded codes > then they canonicalise to ISO-2', () => {
    const map = parseDenylist(
      governed({
        entries: [
          { iso2: ' zz ', legal_basis: 'placeholder basis', reason: 'held' },
        ],
      }),
      NOW,
    );
    expect(map.get('ZZ')?.reason).toBe('held');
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
