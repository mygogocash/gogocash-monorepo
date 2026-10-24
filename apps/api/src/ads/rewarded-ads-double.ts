import {
  DAILY_CHECKIN_BOOST_PLACEMENT_ID,
  DAILY_CHECKIN_DAILY_POINT_CAP,
  boostPointsFor,
} from '@gogocash/contracts';

/**
 * "Watch an ad to double your reward" (ads plan step 2, owner 2026-10-24).
 *
 * A member who was just granted points by an allowlisted source may watch one
 * rewarded ad to receive that grant's points once more. The SSV callback is
 * the only mint, exactly as for the daily bonus; this module holds the pure
 * rules (switches, which grants qualify, how much a double pays, and the
 * ledger identities that make a grant doublable at most once).
 *
 * ## Allowlist (v1)
 *
 * - `daily_checkin`: today's Daily Rewards payout, the Point row keyed
 *   `daily_checkin:{member}:{dayKey}` (action `daily_checkin`).
 * - `quest_task`: a GoGoQuest task reward, the `quest_task_v2` Point row keyed
 *   `quest:{questId}:task:{taskKey}:user:{member}:epoch:{n}`. Referral tasks
 *   (`:referrer:`), display-only partner awards (`partnersoft:`), the GoGoPass
 *   bonus row and reversed awards never qualify.
 *
 * Referral payouts, admin grants, cashback and anything money-backed are not
 * sources: a member can only name one of the two shapes above, and the server
 * derives the ledger key from the session member, never from the request.
 *
 * ## Prize rank
 *
 * Doubles are booked under their own actions with `conversion_id: 0` and keys
 * under `ad_double:v1:`, outside the `quest:{id}:task:` range the GoGoQuest v2
 * leaderboard sums and outside every legacy rank filter (`referral`,
 * `purchase`, `reward_quest_social*`), the same recipe Daily Rewards uses.
 * Watching ads therefore never moves a member up a prize board.
 */

export const REWARDED_ADS_DOUBLE_ENABLED_ENV = 'REWARDED_ADS_DOUBLE_ENABLED';
export const REWARDED_ADS_DOUBLE_MAX_POINTS_ENV =
  'REWARDED_ADS_DOUBLE_MAX_POINTS';

export const AD_REWARD_PLACEMENT_DOUBLE_REWARD = 'double_reward';
/**
 * The Daily Rewards card's own boost placement (contract D4). The app's card
 * already requests it with no grant reference; it means "double today's
 * check-in" and runs through the same double.
 */
export const AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST =
  DAILY_CHECKIN_BOOST_PLACEMENT_ID;

const DEFAULT_DOUBLE_MAX_POINTS = 50;

export const DOUBLE_REWARD_SOURCES = ['daily_checkin', 'quest_task'] as const;
export type DoubleRewardSource = (typeof DOUBLE_REWARD_SOURCES)[number];

export type DoubleRewardGrantRef =
  | { readonly source: 'daily_checkin' }
  | {
      readonly source: 'quest_task';
      readonly questId: string;
      readonly taskKey: string;
    };

/** The Point action a source's grant row must carry to be doubled. */
export const DOUBLEABLE_SOURCE_ACTIONS: Readonly<
  Record<DoubleRewardSource, string>
> = Object.freeze({
  daily_checkin: 'daily_checkin',
  quest_task: 'quest_task_v2',
});

/** The Point action a double of each source is booked under. */
export const DOUBLE_REWARD_ACTIONS: Readonly<
  Record<DoubleRewardSource, string>
> = Object.freeze({
  daily_checkin: 'daily_checkin_boost',
  quest_task: 'quest_task_ad_double',
});

const DOUBLE_REWARD_LEDGER_PREFIX = 'ad_double:v1:';

/** Generated task keys are `task_` + 32 base64url or hex characters. */
export const QUEST_TASK_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const EPOCH_PATTERN = /^(0|[1-9]\d{0,8})$/;

/**
 * Fail-closed brake on the double, separate from `REWARDED_ADS_ENABLED`. Only
 * the literal `"1"` opens it; read at request time.
 */
export function isRewardedAdsDoubleEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[REWARDED_ADS_DOUBLE_ENABLED_ENV] === '1';
}

/**
 * Most points one double may pay. Unset or blank is the default (50); any
 * other value must be a plain positive integer or the double is misconfigured
 * (`null`), which refuses permits and mints nothing.
 */
export function parseRewardedAdsDoubleMaxPoints(
  env: NodeJS.Dict<string> = process.env,
): number | null {
  const raw = env[REWARDED_ADS_DOUBLE_MAX_POINTS_ENV];
  if (raw === undefined || raw.trim() === '') return DEFAULT_DOUBLE_MAX_POINTS;
  if (!/^[1-9]\d*$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * What doubling a grant of `basePoints` pays. A quest task reward pays its
 * points again; a check-in pays `boostPointsFor(base)`, which keeps the day
 * inside the 50-point Daily Rewards ceiling (contract D4: 35 doubles to +15,
 * a 50-point day to 0). Both are capped at `maxPoints`. Anything malformed
 * pays 0: an unexpected value grants nothing rather than something.
 */
export function doubleRewardPoints(
  source: DoubleRewardSource,
  basePoints: number,
  maxPoints: number,
): number {
  if (!Number.isSafeInteger(basePoints) || basePoints < 1) return 0;
  if (!Number.isSafeInteger(maxPoints) || maxPoints < 1) return 0;
  const doubled =
    source === 'daily_checkin'
      ? boostPointsFor(basePoints, DAILY_CHECKIN_DAILY_POINT_CAP)
      : basePoints;
  return Math.max(0, Math.min(doubled, maxPoints));
}

export function dailyCheckinGrantLedgerKey(
  memberHex: string,
  dayKey: string,
): string {
  return `${DOUBLEABLE_SOURCE_ACTIONS.daily_checkin}:${memberHex}:${dayKey}`;
}

/** A plain quest task award's identity, before its `:epoch:{n}` suffix. */
export function questTaskGrantIdentity(
  questId: string,
  taskKey: string,
  memberHex: string,
): string {
  return `quest:${questId}:task:${taskKey}:user:${memberHex}`;
}

/**
 * The double's ledger key. One per grant identity: a check-in day, or a quest
 * task for a member across every award epoch, so a reversed and re-earned
 * task still doubles once.
 */
export function doubleRewardLedgerKey(grantIdentity: string): string {
  return `${DOUBLE_REWARD_LEDGER_PREFIX}${grantIdentity}`;
}

export type ParsedQuestTaskAwardKey = {
  readonly identity: string;
  readonly questId: string;
  readonly taskKey: string;
  readonly epoch: number;
};

/**
 * Reads a `quest_task_v2` ledger key as a plain task award for `memberHex`, or
 * returns null for every other shape: referral pairs, `:stage:purchased`
 * halves, `partnersoft:` awards, compensations, GoGoPass bonus rows and other
 * members' awards.
 */
export function parseQuestTaskAwardKey(
  key: unknown,
  memberHex: string,
): ParsedQuestTaskAwardKey | null {
  if (typeof key !== 'string') return null;
  const parts = key.split(':');
  if (parts.length !== 8) return null;
  const [quest, questId, task, taskKey, user, member, epochLabel, epoch] =
    parts;
  if (
    quest !== 'quest' ||
    task !== 'task' ||
    user !== 'user' ||
    epochLabel !== 'epoch' ||
    !OBJECT_ID_PATTERN.test(questId) ||
    !QUEST_TASK_KEY_PATTERN.test(taskKey) ||
    member !== memberHex ||
    !EPOCH_PATTERN.test(epoch)
  ) {
    return null;
  }
  return {
    identity: questTaskGrantIdentity(questId, taskKey, member),
    questId,
    taskKey,
    epoch: Number(epoch),
  };
}

export function isDoubleRewardSource(
  value: unknown,
): value is DoubleRewardSource {
  return (DOUBLE_REWARD_SOURCES as readonly unknown[]).includes(value);
}

/**
 * The grant reference a double permit stored (`grant_source` + `grant_key`),
 * rebuilt for the mint-time re-check. Null when the stored pair is not a
 * well-formed identity for `memberHex`, which fails the mint closed.
 */
export function grantRefFromIdentity(
  source: unknown,
  identity: unknown,
  memberHex: string,
): DoubleRewardGrantRef | null {
  if (typeof identity !== 'string') return null;
  if (source === 'daily_checkin') {
    const prefix = `${DOUBLEABLE_SOURCE_ACTIONS.daily_checkin}:${memberHex}:`;
    return identity.startsWith(prefix) ? { source: 'daily_checkin' } : null;
  }
  if (source !== 'quest_task') return null;
  const parsed = parseQuestTaskAwardKey(`${identity}:epoch:0`, memberHex);
  if (!parsed || parsed.identity !== identity) return null;
  return {
    source: 'quest_task',
    questId: parsed.questId,
    taskKey: parsed.taskKey,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The grant a permit request names, or null. Quest ids are normalised to the
 * lowercase hex the ledger keys carry; task keys must match the generated
 * shape (no `:`), so a reference can never reach into another key segment.
 */
export function parseDoubleRewardGrantRef(
  value: unknown,
): DoubleRewardGrantRef | null {
  if (!isRecord(value)) return null;
  if (value.source === 'daily_checkin') return { source: 'daily_checkin' };
  if (value.source !== 'quest_task') return null;
  const { questId, taskKey } = value;
  if (typeof questId !== 'string' || !OBJECT_ID_PATTERN.test(questId)) {
    return null;
  }
  if (typeof taskKey !== 'string' || !QUEST_TASK_KEY_PATTERN.test(taskKey)) {
    return null;
  }
  return { source: 'quest_task', questId: questId.toLowerCase(), taskKey };
}
