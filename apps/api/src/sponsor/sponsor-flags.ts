/**
 * Sponsor runtime flags — MVP-E (#2466) + MVP-S OpenQuok ingress (#2467).
 *
 * MVP-E: kill switch is opt-in (`=== '1'`). Unset means NOT killed. Quest-board
 * placement defaults on; homepage Sponsored CTA stays hard-off for MVP.
 *
 * MVP-S: partner-events ingress is fail-closed — only literal `"1"` enables
 * both `SPONSOR_MVP_S_ENABLED` and `SPONSOR_PARTNER_EVENTS_API`.
 *
 * Callers: SponsorService.listLiveBoardMissions, SponsorGoService,
 * SponsorPartnerEventsService, featureFlags (app mirror).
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

export const SPONSOR_MVP_S_ENABLED_ENV = 'SPONSOR_MVP_S_ENABLED';
export const SPONSOR_PARTNER_EVENTS_API_ENV = 'SPONSOR_PARTNER_EVENTS_API';

export const SPONSOR_PARTNER_BEARER_TOKEN_ENV = 'SPONSOR_PARTNER_BEARER_TOKEN';
export const SPONSOR_PARTNER_HMAC_SECRET_ENV = 'SPONSOR_PARTNER_HMAC_SECRET';
export const SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV =
  'SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX';
export const SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV =
  'SPONSOR_PARTNER_HMAC_SECRET_SANDBOX';

export function isSponsorMvpSEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[SPONSOR_MVP_S_ENABLED_ENV] === '1';
}

export function isSponsorPartnerEventsApiEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[SPONSOR_PARTNER_EVENTS_API_ENV] === '1';
}

/** Both MVP-S gates must be on before OpenQuok webhook accepts traffic. */
export function isSponsorPartnerEventsIngressEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return isSponsorMvpSEnabled(env) && isSponsorPartnerEventsApiEnabled(env);
}
