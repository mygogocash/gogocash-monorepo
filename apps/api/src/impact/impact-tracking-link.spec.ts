import {
  IMPACT_PARTNER_ACCOUNT_SID,
  isImpactAccountClickUrl,
  isValidImpactTrackingLink,
  parseImpactClickPath,
} from './impact-tracking-link';

describe('impact-tracking-link', () => {
  it('accepts trusted Impact hop hosts and vanity account click paths', () => {
    expect(
      isValidImpactTrackingLink(
        'https://adguard.sjv.io/c/6999675/3824000/49891',
      ),
    ).toBe(true);
    expect(
      isValidImpactTrackingLink(
        'https://1.envato.market/c/6999675/298927/4662',
      ),
    ).toBe(true);
    expect(
      isImpactAccountClickUrl('https://1.envato.market/c/6999675/298927/4662'),
    ).toBe(true);
  });

  it('allows trailing path segments and query params after the campaign id', () => {
    expect(
      isImpactAccountClickUrl(
        'https://1.envato.market/c/6999675/298927/4662/extra?subId1=x',
      ),
    ).toBe(true);
    expect(
      parseImpactClickPath(
        'https://adguard.sjv.io/c/6999675/3824000/49891/foo?bar=1',
      ),
    ).toEqual({
      accountSid: IMPACT_PARTNER_ACCOUNT_SID,
      adId: 3824000,
      programId: 49891,
    });
  });

  it('rejects wrong partner account sid and non-click paths', () => {
    expect(
      isValidImpactTrackingLink('https://evil.example/c/1111111/298927/4662'),
    ).toBe(false);
    expect(isImpactAccountClickUrl('https://sjv.io/not-a-click')).toBe(false);
  });

  it('parses campaign (program) id from the click path', () => {
    expect(
      parseImpactClickPath(
        'https://getstartedtiktok.pxf.io/c/6999675/1359578/16372',
      ),
    ).toEqual({
      accountSid: IMPACT_PARTNER_ACCOUNT_SID,
      adId: 1359578,
      programId: 16372,
    });
    expect(parseImpactClickPath('https://sjv.io/c/6999675/1/x')).toBeNull();
  });
});
