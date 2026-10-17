/**
 * Switches for the "GoGoCash updates" in-app channel (`inbox`).
 *
 * Both are fail-CLOSED like `NOTIFICATION_CAMPAIGNS_ENABLED` next door: only the
 * literal string `'1'` opens them; unset, `'0'`, `'true'` and `' 1 '` keep them
 * shut. They ship unset. Read on every request and every drain tick, never at
 * module load, so a Railway variable change takes effect without a code change.
 *
 * `CAMPAIGN_INBOX_ENABLED` off:
 *  - `send()` of a campaign that includes `inbox` returns 503
 *    `CAMPAIGN_INBOX_DISABLED`;
 *  - every `/notifications/updates/*` route returns 404 `UPDATES_DISABLED`;
 *  - the outbox consumer parks any batch of an inbox campaign (the campaign
 *    stays resumable; no recipient claim is spent);
 *  - a due inbox schedule is parked for review (`inbox_disabled`).
 *
 * `PROMO_UPDATES_ENABLED` off:
 *  - `send()` of a `promotional` campaign returns 409 `PROMO_UPDATES_LOCKED`;
 *  - the consumer parks promotional batches already in flight;
 *  - a due promotional schedule is parked for review (`promo_locked`).
 */
const CAMPAIGN_INBOX_ENABLED_ENV = 'CAMPAIGN_INBOX_ENABLED';
const PROMO_UPDATES_ENABLED_ENV = 'PROMO_UPDATES_ENABLED';

/**
 * Consent basis for promotional in-app updates (owner question Q2).
 *
 * `opt_in` (the default, and what any unrecognised value means): only members
 * whose `notificationpreferences.marketing_in_app_enabled` is `true` receive a
 * promotional item. `opt_out`: everyone except members whose value is `false`.
 * Service updates ignore this setting.
 */
const PROMO_UPDATES_CONSENT_MODE_ENV = 'PROMO_UPDATES_CONSENT_MODE';

export type PromoUpdatesConsentMode = 'opt_in' | 'opt_out';

export function isCampaignInboxEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[CAMPAIGN_INBOX_ENABLED_ENV] === '1';
}

export function arePromoUpdatesEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[PROMO_UPDATES_ENABLED_ENV] === '1';
}

export function promoUpdatesConsentMode(
  env: NodeJS.Dict<string> = process.env,
): PromoUpdatesConsentMode {
  return env[PROMO_UPDATES_CONSENT_MODE_ENV] === 'opt_out'
    ? 'opt_out'
    : 'opt_in';
}
