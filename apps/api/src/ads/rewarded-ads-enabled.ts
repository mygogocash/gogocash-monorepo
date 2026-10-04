import {
  DAILY_CHECKIN_BOOST_PLACEMENT_ID,
  DAILY_CHECKIN_DAILY_POINT_CAP,
  type DailyCheckinPointAction,
} from '@gogocash/contracts';

export const REWARDED_ADS_ENABLED_ENV = 'REWARDED_ADS_ENABLED';
export const REWARDED_ADS_POINTS_ENV = 'REWARDED_ADS_POINTS';
export const REWARDED_ADS_DAILY_CAP_ENV = 'REWARDED_ADS_DAILY_CAP';
const REWARDED_ADS_PERMIT_ISSUANCE_PAUSED_ENV =
  'REWARDED_ADS_PERMIT_ISSUANCE_PAUSED';

export const AD_REWARD_ACTION = 'ad_reward';
export const AD_REWARD_PLACEMENT_DAILY_BONUS = 'daily_bonus';
/**
 * Daily Rewards ad boost (plan 2026-09-27-v2-engagement, D4). A permit for it
 * is issued only after today's check-in, snapshots `day_key` and
 * `boost_points`, and mints through the same SSV callback.
 */
export const AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST =
  DAILY_CHECKIN_BOOST_PLACEMENT_ID;
export const REWARDED_AD_PLACEMENTS = [
  AD_REWARD_PLACEMENT_DAILY_BONUS,
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
] as const;
export type RewardedAdPlacementId = (typeof REWARDED_AD_PLACEMENTS)[number];
/** Point ledger action for a boost mint; `conversion_id: 0`, key `ssv:{txn}`. */
export const DAILY_CHECKIN_BOOST_ACTION: DailyCheckinPointAction =
  'daily_checkin_boost';
/**
 * A boost is `min(base, cap − base)`, so it can never exceed half the daily
 * cap (25 of 50). A stored snapshot outside 1..25 is corrupt and never mints.
 */
export const MAX_DAILY_CHECKIN_BOOST_POINTS = Math.floor(
  DAILY_CHECKIN_DAILY_POINT_CAP / 2,
);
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

/**
 * #3011 — the cutover's issue-vs-redeem gate (inbound manifest strategy
 * `stop-issuance` for GET and POST /ads/rewarded/ssv). Only the literal `"1"`
 * pauses permit issuance; the SSV callback keeps redeeming permits issued
 * before the pause until their 15-minute TTL ends. Live by T-15 (the freeze
 * manifest's `t_minus_15_settings`), it leaves no redeemable permit at T-0
 * without dropping a mint, which turning REWARDED_ADS_ENABLED off would do.
 * Live, not set: a Railway variable change redeploys the service, and a permit
 * issued until the new deployment serves stays redeemable for its TTL, so the
 * plan §9.4 runbook applies it early enough to cover the redeploy. Read per
 * request; unset or any other value changes nothing.
 */
export function isRewardedAdsPermitIssuancePaused(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[REWARDED_ADS_PERMIT_ISSUANCE_PAUSED_ENV] === '1';
}

/**
 * One boot line for the switch, so the deployment that carries it can be
 * confirmed without issuing a permit. The raw value is never echoed.
 */
export function describeRewardedAdsPermitIssuance(
  env: NodeJS.Dict<string> = process.env,
): string {
  const raw = env[REWARDED_ADS_PERMIT_ISSUANCE_PAUSED_ENV];
  const config = raw === undefined ? 'unset' : raw === '1' ? '1' : 'other';
  const state = isRewardedAdsPermitIssuancePaused(env) ? 'paused' : 'open';
  return `rewarded-ads permit-issuance=${state} config=${config}`;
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

/** True for a boost snapshot a mint may pay: an integer in 1..25. */
export function isValidBoostSnapshot(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_DAILY_CHECKIN_BOOST_POINTS
  );
}
