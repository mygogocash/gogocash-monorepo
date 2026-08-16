import {
  DEFAULT_MARKET,
  isLaunchedMarket,
  isSupportedMarket,
  launchedMarkets,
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
describe('launchedMarkets', () => {
  it('given no env > then only the default market is launched', () => {
    expect(launchedMarkets({})).toEqual([DEFAULT_MARKET]);
  });

  it('given a declared list > then those markets launch alongside the default', () => {
    expect(launchedMarkets({ LAUNCHED_MARKETS: 'VN,PH' })).toEqual([
      DEFAULT_MARKET,
      'VN',
      'PH',
    ]);
  });

  it('given padding and mixed case > then the list still parses', () => {
    expect(launchedMarkets({ LAUNCHED_MARKETS: ' vn , Ph ' })).toEqual([
      DEFAULT_MARKET,
      'VN',
      'PH',
    ]);
  });

  it('given an unsupported region > then it is ignored, never folded to TH', () => {
    // Strict parsing on purpose: silently reading 'SG' as TH would make the
    // allowlist claim to have launched a market that does not exist.
    expect(launchedMarkets({ LAUNCHED_MARKETS: 'SG,ZZ' })).toEqual([
      DEFAULT_MARKET,
    ]);
  });

  it('given a list omitting TH > then the home market is still launched', () => {
    // The default market is where every unplaceable account lands, so it
    // cannot be switched off by configuration without stranding registration.
    expect(launchedMarkets({ LAUNCHED_MARKETS: 'VN' })).toEqual([
      DEFAULT_MARKET,
      'VN',
    ]);
  });

  it('given duplicates > then each market appears once', () => {
    expect(launchedMarkets({ LAUNCHED_MARKETS: 'VN,VN,TH' })).toEqual([
      DEFAULT_MARKET,
      'VN',
    ]);
  });
});

describe('isLaunchedMarket', () => {
  it('given an unlaunched supported market > then false', () => {
    expect(isLaunchedMarket('VN', {})).toBe(false);
  });

  it('given a launched market > then true', () => {
    expect(isLaunchedMarket('VN', { LAUNCHED_MARKETS: 'VN' })).toBe(true);
  });

  it('given the default market > then true regardless of env', () => {
    expect(isLaunchedMarket(DEFAULT_MARKET, {})).toBe(true);
  });
});

describe('toLaunchedMarket', () => {
  it('given a client declaring an unlaunched market > then the default market', () => {
    // The fee region and the USD ledger lane both hang off this value, so an
    // unlaunched claim must not place the account.
    expect(toLaunchedMarket('VN', {})).toBe(DEFAULT_MARKET);
  });

  it('given a client declaring a launched market > then that market', () => {
    expect(toLaunchedMarket('vietnam', { LAUNCHED_MARKETS: 'VN' })).toBe('VN');
  });

  it('given absent or malformed input > then the default market', () => {
    for (const value of [undefined, null, '', '  ', 42, {}]) {
      expect(toLaunchedMarket(value, { LAUNCHED_MARKETS: 'VN' })).toBe(
        DEFAULT_MARKET,
      );
    }
  });

  it('never returns a market outside the launched set', () => {
    for (const value of ['SG', 'SEA', 'VN', 'PH', 'LA', 'TH']) {
      expect(launchedMarkets({ LAUNCHED_MARKETS: 'VN' })).toContain(
        toLaunchedMarket(value, { LAUNCHED_MARKETS: 'VN' }),
      );
    }
  });
});
