import {
  REWARDED_ADS_DAILY_CAP_ENV,
  REWARDED_ADS_ENABLED_ENV,
  REWARDED_ADS_POINTS_ENV,
  isRewardedAdsEnabled,
  parseRewardedAdUnitAllowlist,
  parseRewardedAdsDailyCap,
  parseRewardedAdsPoints,
  rewardedAdUnitKey,
} from './rewarded-ads-enabled';

describe('rewarded ads kill switch', () => {
  it('is fail-closed unless the literal 1 is set', () => {
    expect(REWARDED_ADS_ENABLED_ENV).toBe('REWARDED_ADS_ENABLED');
    expect(isRewardedAdsEnabled({})).toBe(false);
    expect(isRewardedAdsEnabled({ REWARDED_ADS_ENABLED: '' })).toBe(false);
    expect(isRewardedAdsEnabled({ REWARDED_ADS_ENABLED: '0' })).toBe(false);
    expect(isRewardedAdsEnabled({ REWARDED_ADS_ENABLED: 'true' })).toBe(false);
    expect(isRewardedAdsEnabled({ REWARDED_ADS_ENABLED: ' 1' })).toBe(false);
    expect(isRewardedAdsEnabled({ REWARDED_ADS_ENABLED: '1' })).toBe(true);
  });

  it('defaults points and daily cap, and refuses non-integers', () => {
    expect(REWARDED_ADS_POINTS_ENV).toBe('REWARDED_ADS_POINTS');
    expect(REWARDED_ADS_DAILY_CAP_ENV).toBe('REWARDED_ADS_DAILY_CAP');
    expect(parseRewardedAdsPoints({})).toBe(1);
    expect(parseRewardedAdsDailyCap({})).toBe(5);
    expect(parseRewardedAdsPoints({ REWARDED_ADS_POINTS: '3' })).toBe(3);
    expect(parseRewardedAdsDailyCap({ REWARDED_ADS_DAILY_CAP: '10' })).toBe(10);
    expect(parseRewardedAdsPoints({ REWARDED_ADS_POINTS: '0' })).toBeNull();
    expect(parseRewardedAdsPoints({ REWARDED_ADS_POINTS: '1.5' })).toBeNull();
    expect(
      parseRewardedAdsDailyCap({ REWARDED_ADS_DAILY_CAP: 'abc' }),
    ).toBeNull();
  });
});

describe('rewarded ad unit allowlist', () => {
  // The console shows `ca-app-pub-<publisher>/<unit>`; the SSV callback sends
  // only `<unit>` (developers.google.com/admob/ios/ssv).
  it('keys a console id and a bare callback id the same way', () => {
    expect(rewardedAdUnitKey('ca-app-pub-5764948750549562/9016380623')).toBe(
      '9016380623',
    );
    expect(rewardedAdUnitKey(' 9016380623 ')).toBe('9016380623');
    expect(rewardedAdUnitKey('')).toBe('');
  });

  it('stores both forms as keys and leaves an unset list empty', () => {
    expect([
      ...parseRewardedAdUnitAllowlist({
        ADMOB_REWARDED_AD_UNIT_IDS:
          'ca-app-pub-5764948750549562/9016380623, 6198877100,',
      }),
    ]).toEqual(['9016380623', '6198877100']);
    expect(parseRewardedAdUnitAllowlist({}).size).toBe(0);
    expect(
      parseRewardedAdUnitAllowlist({ ADMOB_REWARDED_AD_UNIT_IDS: ' , ' }).size,
    ).toBe(0);
  });

  it('keeps a malformed entry whole, so a typo still turns the check on', () => {
    const allowlist = parseRewardedAdUnitAllowlist({
      ADMOB_REWARDED_AD_UNIT_IDS: 'ca-app-pub-5764948750549562/',
    });
    expect([...allowlist]).toEqual(['ca-app-pub-5764948750549562/']);
    // A callback with no ad_unit keys to '' and must never match.
    expect(allowlist.has(rewardedAdUnitKey(''))).toBe(false);
  });

  it('keeps any other shape whole, even one that ends in a real unit number', () => {
    for (const entry of [
      'garbage/6198877100',
      'ca-app-pub-1/2/6198877100',
      '/6198877100',
      'ca-app-pub-x/6198877100',
      'ca-app-pub-5764948750549562~6198877100',
    ]) {
      const allowlist = parseRewardedAdUnitAllowlist({
        ADMOB_REWARDED_AD_UNIT_IDS: entry,
      });
      expect([...allowlist]).toEqual([entry]);
      expect(allowlist.has(rewardedAdUnitKey('6198877100'))).toBe(false);
    }
  });
});
