import {
  isSponsorHomepageCtaEnabled,
  isSponsorKillAllEnabled,
  isSponsorQuestBoardPlacementEnabled,
} from './sponsor-flags';

describe('sponsor-flags (#2466)', () => {
  it('kill-all is opt-in (unset = not killed)', () => {
    expect(isSponsorKillAllEnabled(undefined)).toBe(false);
    expect(isSponsorKillAllEnabled('0')).toBe(false);
    expect(isSponsorKillAllEnabled('1')).toBe(true);
  });

  it('quest-board placement defaults on', () => {
    expect(isSponsorQuestBoardPlacementEnabled(undefined)).toBe(true);
    expect(isSponsorQuestBoardPlacementEnabled('0')).toBe(false);
  });

  it('homepage CTA stays off unless explicit 1', () => {
    expect(isSponsorHomepageCtaEnabled(undefined)).toBe(false);
    expect(isSponsorHomepageCtaEnabled('0')).toBe(false);
    expect(isSponsorHomepageCtaEnabled('1')).toBe(true);
  });
});
