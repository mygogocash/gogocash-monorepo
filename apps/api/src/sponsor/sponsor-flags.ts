/**
 * Sponsor MVP-E runtime flags (#2466).
 *
 * Kill switch is opt-in (`=== '1'`). Unset means NOT killed. Quest-board
 * placement defaults on; homepage Sponsored CTA stays hard-off for MVP.
 *
 * Callers: SponsorService.listLiveBoardMissions, SponsorGoService,
 * featureFlags (app mirror). Specs: sponsor-flags.spec.ts.
 */

export function isSponsorKillAllEnabled(
  value: string | undefined = process.env.SPONSOR_KILL_ALL,
): boolean {
  return value === '1';
}

/** Product flag sponsor_quest_board_placement — default on. */
export function isSponsorQuestBoardPlacementEnabled(
  value: string | undefined = process.env.SPONSOR_QUEST_BOARD_PLACEMENT,
): boolean {
  return value !== '0';
}

/**
 * Product flag sponsor_homepage_cta — MVP hard-off. Only literal "1" would
 * enable; no shopper surface reads this yet.
 */
export function isSponsorHomepageCtaEnabled(
  value: string | undefined = process.env.SPONSOR_HOMEPAGE_CTA,
): boolean {
  return value === '1';
}

export function assertSponsorNotKilled(): void {
  if (isSponsorKillAllEnabled()) {
    const error = new Error('Sponsor kill switch is active');
    (error as Error & { code?: string }).code = 'SPONSOR_KILL_ALL';
    throw error;
  }
}
