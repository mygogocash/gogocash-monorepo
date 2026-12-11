export const REWARDED_ADS_ENABLED_ENV = 'REWARDED_ADS_ENABLED';
export const REWARDED_ADS_POINTS_ENV = 'REWARDED_ADS_POINTS';
export const REWARDED_ADS_DAILY_CAP_ENV = 'REWARDED_ADS_DAILY_CAP';
const ADMOB_REWARDED_AD_UNIT_IDS_ENV = 'ADMOB_REWARDED_AD_UNIT_IDS';

export const AD_REWARD_ACTION = 'ad_reward';
export const AD_REWARD_PLACEMENT_DAILY_BONUS = 'daily_bonus';
const AD_REWARD_IDEMPOTENCY_PREFIX = 'ssv:';
export const AD_REWARD_CONVERSION_ID = 0;
export const AD_REWARD_PERMIT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_AD_REWARD_POINTS = 1;
const DEFAULT_AD_REWARD_DAILY_CAP = 5;

/**
 * #2312 — Rewarded-ad mint ships dark. Only the literal `"1"` opens permit,
 * status, and SSV mint. Read at request time so flipping the env does not
 * require a new deploy image. Same idiom as `COMPARE_ENABLED`.
 */
export function isRewardedAdsEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[REWARDED_ADS_ENABLED_ENV] === '1';
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
): number | null {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^[1-9]\d*$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return value;
}

export function parseRewardedAdsPoints(
  env: NodeJS.Dict<string> = process.env,
): number | null {
  return parsePositiveInt(
    env[REWARDED_ADS_POINTS_ENV],
    DEFAULT_AD_REWARD_POINTS,
  );
}

export function parseRewardedAdsDailyCap(
  env: NodeJS.Dict<string> = process.env,
): number | null {
  return parsePositiveInt(
    env[REWARDED_ADS_DAILY_CAP_ENV],
    DEFAULT_AD_REWARD_DAILY_CAP,
  );
}

export function adRewardIdempotencyKey(transactionId: string): string {
  return `${AD_REWARD_IDEMPOTENCY_PREFIX}${transactionId}`;
}

const BARE_AD_UNIT = /^\d+$/;
const CONSOLE_AD_UNIT = /^ca-app-pub-\d+\/(\d+)$/;

/**
 * The part of an AdMob ad unit id that the SSV callback carries. The AdMob
 * console shows `ca-app-pub-<publisher>/<unit>`, but Google's callback sends
 * only the numeric unit (`ad_unit=2747237135` in
 * developers.google.com/admob/ios/ssv), so the allowlist and the callback are
 * both compared on that unit number. Only those two shapes are read. Any other
 * value keeps its full text, so a malformed entry still turns the check on and
 * matches nothing, even one that ends in a real unit number.
 */
export function rewardedAdUnitKey(raw: string): string {
  const trimmed = raw.trim();
  if (BARE_AD_UNIT.test(trimmed)) return trimmed;
  return CONSOLE_AD_UNIT.exec(trimmed)?.[1] ?? trimmed;
}

/**
 * Our rewarded ad units, comma-separated, written as the console shows them
 * (`ca-app-pub-…/…`) or as the bare unit number; both are stored as
 * `rewardedAdUnitKey`. SSV proves Google signed a callback, not that the ad
 * was ours: any AdMob publisher's app can send a signed callback carrying our
 * permit. Empty/unset = not enforced, so provisioning the ids is what turns
 * the check on.
 */
export function parseRewardedAdUnitAllowlist(
  env: NodeJS.Dict<string> = process.env,
): ReadonlySet<string> {
  return new Set(
    (env[ADMOB_REWARDED_AD_UNIT_IDS_ENV] ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .map(rewardedAdUnitKey),
  );
}
