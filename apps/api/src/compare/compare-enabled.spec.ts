import { COMPARE_ENABLED_ENV, isCompareEnabled } from './compare-enabled';

describe('isCompareEnabled', () => {
  it('is fail-closed unless the literal 1 is set', () => {
    expect(COMPARE_ENABLED_ENV).toBe('COMPARE_ENABLED');
    expect(isCompareEnabled({})).toBe(false);
    expect(isCompareEnabled({ COMPARE_ENABLED: '' })).toBe(false);
    expect(isCompareEnabled({ COMPARE_ENABLED: '0' })).toBe(false);
    expect(isCompareEnabled({ COMPARE_ENABLED: 'true' })).toBe(false);
    expect(isCompareEnabled({ COMPARE_ENABLED: '1' })).toBe(true);
  });
});
