import { maskPublicDisplayName } from './public-display-name';

describe('maskPublicDisplayName', () => {
  it('given a name shorter than three characters > then sends it as is, which the app has always shown in full', () => {
    // The app's own rule turns "ab" into "ab...ab". Sending "ab...ab" instead would make it
    // re-mask that into "ab.....ab"; sending "ab" keeps every app build showing what it showed.
    expect(maskPublicDisplayName('ab')).toBe('ab');
    expect(maskPublicDisplayName(' x ')).toBe('x');
  });

  it('given a name of 11 characters or fewer > then keeps the first and last three around "..."', () => {
    expect(maskPublicDisplayName('Lay Lai')).toBe('Lay...Lai');
  });

  it('given a longer name > then keeps the first and last six around "..."', () => {
    expect(maskPublicDisplayName('Alexandria Ocasio')).toBe('Alexan...Ocasio');
  });

  it('given surrounding whitespace > then masks the trimmed name', () => {
    expect(maskPublicDisplayName('  Lay Lai  ')).toBe('Lay...Lai');
  });

  it('given an empty, blank or missing name > then returns an empty string', () => {
    expect(maskPublicDisplayName('')).toBe('');
    expect(maskPublicDisplayName('   ')).toBe('');
    expect(maskPublicDisplayName(undefined)).toBe('');
    expect(maskPublicDisplayName(null)).toBe('');
  });

  it('given an already masked name > then masking it again changes nothing, so the app can re-apply its own rule', () => {
    for (const name of [
      'Lay Lai',
      'Alexandria Ocasio',
      'Ann',
      'จารุวรรณ วนันท์',
    ]) {
      const once = maskPublicDisplayName(name);
      expect(maskPublicDisplayName(once)).toBe(once);
    }
  });
});
