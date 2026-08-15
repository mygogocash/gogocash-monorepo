import {
  DEFAULT_MARKET,
  isSupportedMarket,
  SUPPORTED_MARKETS,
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
