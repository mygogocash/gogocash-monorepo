import {
  isDerivedIdNetwork,
  legacyNetworkConversionId,
  networkConversionId,
} from './network-conversion-id';

/** 2^52 + 1 and 2^53 - 1: the range no other conversion writer uses. */
const LOWEST = 4503599627370497;
const HIGHEST = 9007199254740991;

describe('networkConversionId (#3110)', () => {
  it('given known orders > then the ids are pinned', () => {
    expect(networkConversionId('optimise', 'OPT12345')).toBe(8987341635016171);
    expect(networkConversionId('accesstrade', 'AT-ORD-998')).toBe(
      5885654778311708,
    );
    expect(networkConversionId('optimise', 'Aa')).toBe(4897010986641693);
    expect(networkConversionId('optimise', 'BB')).toBe(7258350234512596);
  });

  it('given any order id > then the id is a safe integer above every Involve, reward and legacy id', () => {
    const samples = [
      '',
      ' ',
      '0',
      'ไทย-1',
      'x'.repeat(10_000),
      ...Array.from({ length: 2_000 }, (_, i) => `C-${i}`),
    ];
    for (const network of ['optimise', 'accesstrade'] as const) {
      for (const id of samples) {
        const value = networkConversionId(network, id);
        expect(Number.isSafeInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(LOWEST);
        expect(value).toBeLessThanOrEqual(HIGHEST);
      }
    }
  });

  it('given 100,000 order ids per network > then no two share an id, within or across networks', () => {
    const seen = new Set<number>();
    for (const network of ['optimise', 'accesstrade'] as const) {
      for (let i = 0; i < 100_000; i += 1) {
        seen.add(networkConversionId(network, `${i}`));
      }
    }
    expect(seen.size).toBe(200_000);
  });

  it('given the two order ids the old hash could not tell apart > then they get different ids', () => {
    expect(legacyNetworkConversionId('optimise', 'Aa')).toBe(
      legacyNetworkConversionId('optimise', 'BB'),
    );
    expect(networkConversionId('optimise', 'Aa')).not.toBe(
      networkConversionId('optimise', 'BB'),
    );
  });
});

describe('legacyNetworkConversionId (#3110)', () => {
  it('given the orders the mappers stored before #3110 > then it returns the ids they were stored under', () => {
    expect(legacyNetworkConversionId('optimise', 'OPT12345')).toBe(345128345);
    expect(legacyNetworkConversionId('accesstrade', 'AT-ORD-998')).toBe(
      595551142,
    );
    expect(legacyNetworkConversionId('optimise', 'Aa')).toBe(1010183577);
    expect(legacyNetworkConversionId('accesstrade', 'Aa')).toBe(1422997464);
  });
});

describe('isDerivedIdNetwork (#3110)', () => {
  it('given each source > then only Optimise and AccessTrade derive their id', () => {
    expect(isDerivedIdNetwork('optimise')).toBe(true);
    expect(isDerivedIdNetwork('accesstrade')).toBe(true);
    expect(isDerivedIdNetwork('involve')).toBe(false);
    expect(isDerivedIdNetwork('impact')).toBe(false);
    expect(isDerivedIdNetwork(undefined)).toBe(false);
  });
});
