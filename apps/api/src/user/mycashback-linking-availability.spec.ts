import {
  assertMyCashbackAccountLinkingEnabled,
  resolveMyCashbackClaimEnabled,
} from './mycashback-linking-availability';

describe('resolveMyCashbackClaimEnabled', () => {
  it('keeps new account linking disabled even when deployment configuration says true', () => {
    expect(
      resolveMyCashbackClaimEnabled({ MYCASHBACK_CLAIM_ENABLED: 'true' }),
    ).toBe(false);
  });

  it('remains fail-closed for unset and false deployment configuration', () => {
    expect(resolveMyCashbackClaimEnabled({})).toBe(false);
    expect(
      resolveMyCashbackClaimEnabled({ MYCASHBACK_CLAIM_ENABLED: 'false' }),
    ).toBe(false);
  });

  it('rejects write-capable maintenance runs', () => {
    expect(() => assertMyCashbackAccountLinkingEnabled()).toThrow(
      'MyCashback account linking is product-disabled',
    );
  });
});
