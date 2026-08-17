import {
  launchedMarketsFrom,
  type MarketAvailabilityRowLike,
  resolveMarketAvailability,
} from '@gogocash/contracts';

import {
  DEFAULT_MARKET,
  isSupportedMarket,
  marketListFilterMatch,
  parseMarketListFilter,
  SUPPORTED_MARKETS,
  toLaunchedMarket,
  toMarket,
} from './market';

describe('toMarket', () => {
  it('accepts every supported market as canonical ISO-2', () => {
    for (const market of SUPPORTED_MARKETS) {
      expect(toMarket(market)).toBe(market);
    }
  });

  it('canonicalises case and padding', () => {
    expect(toMarket(' vn ')).toBe('VN');
    expect(toMarket('ph')).toBe('PH');
    expect(toMarket('La')).toBe('LA');
  });

  it('accepts full English names through the shared country table', () => {
    expect(toMarket('vietnam')).toBe('VN');
    expect(toMarket('Philippines')).toBe('PH');
    expect(toMarket('laos')).toBe('LA');
    expect(toMarket('Thailand')).toBe('TH');
  });

  it('falls back to DEFAULT_MARKET for unlaunched regions', () => {
    // Regions the client region picker offers but we have not launched.
    for (const region of ['SG', 'MY', 'ID', 'JP', 'TW', 'CN', 'SEA']) {
      expect(toMarket(region)).toBe(DEFAULT_MARKET);
    }
  });

  it('falls back to DEFAULT_MARKET for absent or malformed input', () => {
    expect(toMarket(undefined)).toBe(DEFAULT_MARKET);
    expect(toMarket(null)).toBe(DEFAULT_MARKET);
    expect(toMarket('')).toBe(DEFAULT_MARKET);
    expect(toMarket('   ')).toBe(DEFAULT_MARKET);
    expect(toMarket(42)).toBe(DEFAULT_MARKET);
    expect(toMarket({})).toBe(DEFAULT_MARKET);
    expect(toMarket('not-a-place')).toBe(DEFAULT_MARKET);
  });

  it('never returns an unsupported value (registration must not fail)', () => {
    const inputs = ['XX', 'usa', 'SEA', '', null, undefined, 0, [], 'th '];
    for (const input of inputs) {
      expect(isSupportedMarket(toMarket(input))).toBe(true);
    }
  });
});

describe('isSupportedMarket', () => {
  it('is strict about case and type', () => {
    expect(isSupportedMarket('VN')).toBe(true);
    expect(isSupportedMarket('vn')).toBe(false);
    expect(isSupportedMarket(undefined)).toBe(false);
  });
});

// #1890 — the admin list `?market=` filter. This is deliberately NOT `toMarket`:
// `toMarket` is the WRITE canonicaliser and folds anything unrecognised to TH so
// registration cannot fail. Doing that on a READ filter would silently answer
// "?market=SG" with the Thai list, which reads to the operator as "Singapore has
// these users". A filter that cannot be honoured is dropped instead.
describe('parseMarketListFilter', () => {
  it('accepts every supported market, case-insensitively and padded', () => {
    for (const market of SUPPORTED_MARKETS) {
      expect(parseMarketListFilter(market)).toBe(market);
      expect(parseMarketListFilter(market.toLowerCase())).toBe(market);
      expect(parseMarketListFilter(`  ${market}  `)).toBe(market);
    }
  });

  it('ignores an unlaunched or unknown market instead of folding it to TH', () => {
    for (const region of ['SG', 'MY', 'ID', 'SEA', 'not-a-place', 'XX']) {
      expect(parseMarketListFilter(region)).toBeUndefined();
    }
  });

  it('ignores absent and malformed input so the unfiltered list is unchanged', () => {
    for (const input of [undefined, null, '', '   ', 42, {}, []]) {
      expect(parseMarketListFilter(input)).toBeUndefined();
    }
  });

  it('never returns a value outside SUPPORTED_MARKETS', () => {
    for (const input of ['th', 'VN', 'SG', '', null, 0, 'Thailand']) {
      const parsed = parseMarketListFilter(input);
      expect(parsed === undefined || isSupportedMarket(parsed)).toBe(true);
    }
  });

  // Full English names are a WRITE-side affordance (`toMarket('vietnam')`).
  // The admin `<select>` only ever emits ISO-2, so the read filter stays a
  // strict code match — no accidental fuzzy bucket for an operator.
  it('does not accept full country names', () => {
    expect(parseMarketListFilter('Thailand')).toBeUndefined();
    expect(parseMarketListFilter('vietnam')).toBeUndefined();
  });
});

describe('marketListFilterMatch', () => {
  // A row written before the `market` field existed has no market. By the
  // storage contract (`toMarket(undefined) === 'TH'`) it IS a TH row, so the
  // TH view must still show it — otherwise every legacy withdrawal, conversion
  // and user disappears the moment an operator picks the home market.
  it('matches missing and null alongside TH for the default market', () => {
    expect(marketListFilterMatch(DEFAULT_MARKET)).toEqual({
      $in: [DEFAULT_MARKET, null],
    });
  });

  it('is an exact match for every non-default market', () => {
    for (const market of SUPPORTED_MARKETS.filter(
      (candidate) => candidate !== DEFAULT_MARKET,
    )) {
      expect(marketListFilterMatch(market)).toBe(market);
    }
  });
});

/**
 * Launch gating (#1922, #1923). `market` arrives as a plain client field on the
 * registration payload — and so does `country`, so the two cannot vouch for
 * each other. This server-controlled allowlist is what decides which markets an
 * account may actually be placed in.
 */
describe('toLaunchedMarket', () => {
  /**
   * The allowlist is the recorded `market_availability` state (#1953), not the
   * `LAUNCHED_MARKETS` environment variable it replaced, so these fixtures are
   * rows — the same rows the admin panel writes. The env parser itself now
   * lives in the backfill script and is covered by its spec.
   */
  const availabilityOf = (...rows: MarketAvailabilityRowLike[]) =>
    resolveMarketAvailability(rows);

  /** Nothing recorded: only the home market is open. */
  const NO_ROWS = availabilityOf();
  const VN_OPEN = availabilityOf({ market: 'VN', launched: true });

  it('given a client declaring an unlaunched market > then the default market', () => {
    // The fee region and the USD ledger lane both hang off this value, so an
    // unlaunched claim must not place the account.
    expect(toLaunchedMarket('VN', NO_ROWS)).toBe(DEFAULT_MARKET);
  });

  it('given a client declaring a launched market > then that market', () => {
    // Full country names still canonicalise: this is the write side.
    expect(toLaunchedMarket('vietnam', VN_OPEN)).toBe('VN');
  });

  it('given an explicitly closed market > then the default market', () => {
    // A recorded `launched: false` is an operator decision, and outranks a
    // client that declares the market anyway.
    expect(
      toLaunchedMarket('VN', availabilityOf({ market: 'VN', launched: false })),
    ).toBe(DEFAULT_MARKET);
  });

  it('given absent or malformed input > then the default market', () => {
    for (const value of [undefined, null, '', '  ', 42, {}]) {
      expect(toLaunchedMarket(value, VN_OPEN)).toBe(DEFAULT_MARKET);
    }
  });

  it('given a row trying to close the home market > then placement still works', () => {
    // Every unplaceable account falls back to the home market, so no recorded
    // row may close it — otherwise registration itself is stranded.
    const availability = availabilityOf({
      market: DEFAULT_MARKET,
      launched: false,
    });
    expect(toLaunchedMarket(DEFAULT_MARKET, availability)).toBe(DEFAULT_MARKET);
    expect(toLaunchedMarket('SG', availability)).toBe(DEFAULT_MARKET);
  });

  it('never returns a market that is not launched', () => {
    for (const value of ['SG', 'SEA', 'VN', 'PH', 'LA', 'TH']) {
      expect(launchedMarketsFrom(VN_OPEN)).toContain(
        toLaunchedMarket(value, VN_OPEN),
      );
    }
  });
});
