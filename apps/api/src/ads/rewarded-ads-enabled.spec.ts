import {
  REWARDED_ADS_DAILY_CAP_ENV,
  REWARDED_ADS_ENABLED_ENV,
  REWARDED_ADS_POINTS_ENV,
  isRewardedAdsEnabled,
  parseRewardedAdsDailyCap,
  parseRewardedAdsPoints,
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
