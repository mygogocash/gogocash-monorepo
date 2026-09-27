import {
  normalizeGoGoPassPeriodType,
  normalizeGoGoPassStore,
} from '@gogocash/contracts';

/**
 * GoGoPass trial reminder policy (brief slice C2): who gets the "your free
 * trial ends on {date}" push and in-app row, and when.
 *
 * Pure on purpose: every rule here is a product or consumer-protection
 * decision, so it is testable without Nest, Mongo or a push transport. The
 * scheduled job in `gogopass-trial-reminder.service.ts` only loads rows and
 * dispatches what this module approves.
 *
 * The reminder claims a charge is coming, so it fails closed on every doubt:
 * not a trial, not renewing, a store we cannot name, a stale row or a missing
 * per-trial identity all mean "send nothing". A missed reminder is recoverable
 * (the store still shows the renewal and the member can cancel there); a false
 * "you will be charged" is not.
 */

export const GOGOPASS_TRIAL_REMINDER_EVENT = 'gogopass.trial_ending' as const;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Asia/Bangkok is UTC+7 all year (no daylight saving), so this is exact. */
const BANGKOK_OFFSET_MS = 7 * HOUR_MS;

/** Brief section 3 timeline: "{end - 3d}: we remind you", on the Bangkok calendar. */
const GOGOPASS_TRIAL_REMINDER_DAYS_BEFORE_END = 3;
/**
 * Apple needs auto-renew turned off at least 24 hours before the period ends,
 * so a reminder with less time left could not be acted on. It is not sent.
 */
const GOGOPASS_TRIAL_REMINDER_MIN_LEAD_MS = 24 * HOUR_MS;
/**
 * Same freshness rule as benefits (brief section 5): a row not re-verified
 * with RevenueCat for 24 hours may no longer be renewing (a cancel the webhook
 * missed), so it cannot back a "you will be charged" message.
 */
const GOGOPASS_TRIAL_REMINDER_MAX_STALENESS_MS = 24 * HOUR_MS;
/** Bangkok local hours a reminder may be sent, as [start, end). No night pushes. */
const GOGOPASS_TRIAL_REMINDER_SEND_HOURS = { end: 21, start: 9 } as const;

const ENABLED_SPELLINGS = new Set(['1', 'true', 'yes']);
const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * `GOGOPASS_TRIAL_REMINDER_ENABLED`: default OFF. Only `1`, `true` or `yes`
 * (trimmed, any case) turns it on, the same spellings as the other GoGoPass
 * API flags; a typo leaves it off.
 */
export function isGoGoPassTrialReminderEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.GOGOPASS_TRIAL_REMINDER_ENABLED?.trim().toLowerCase() ?? '';
  return ENABLED_SPELLINGS.has(raw);
}

function bangkokDayIndex(ms: number): number {
  return Math.floor((ms + BANGKOK_OFFSET_MS) / DAY_MS);
}

export function isWithinGoGoPassTrialReminderSendingHours(now: Date): boolean {
  const ms = now.getTime();
  if (!Number.isFinite(ms)) return false;
  const bangkokMs = ms + BANGKOK_OFFSET_MS;
  const hour = Math.floor((((bangkokMs % DAY_MS) + DAY_MS) % DAY_MS) / HOUR_MS);
  return (
    hour >= GOGOPASS_TRIAL_REMINDER_SEND_HOURS.start &&
    hour < GOGOPASS_TRIAL_REMINDER_SEND_HOURS.end
  );
}

/**
 * The `end_date` range a query may pre-filter on. It is a superset of the
 * exact window: more than 24 hours away, and before the Bangkok midnight that
 * starts the fourth calendar day from today. {@link decideGoGoPassTrialReminder}
 * re-checks every row exactly.
 */
export function goGoPassTrialReminderEndDateRange(now: Date): {
  after: Date;
  before: Date;
} {
  const ms = now.getTime();
  const startOfBangkokDayMs = bangkokDayIndex(ms) * DAY_MS - BANGKOK_OFFSET_MS;
  return {
    after: new Date(ms + GOGOPASS_TRIAL_REMINDER_MIN_LEAD_MS),
    before: new Date(
      startOfBangkokDayMs +
        (GOGOPASS_TRIAL_REMINDER_DAYS_BEFORE_END + 1) * DAY_MS,
    ),
  };
}

/**
 * The Membership fields the policy reads, all `unknown`: rows are loaded lean
 * and `provider_period_type` is written by the A3 projection, so a row written
 * before it exists simply has no period and is not a trial.
 */
export type GoGoPassTrialReminderCandidate = {
  _id?: unknown;
  benefits_terminated_at?: unknown;
  end_date?: unknown;
  last_verified_at?: unknown;
  original_purchase_at?: unknown;
  provider_entitlement_id?: unknown;
  provider_environment?: unknown;
  provider_period_type?: unknown;
  provider_product_id?: unknown;
  provider_store?: unknown;
  source?: unknown;
  status?: unknown;
  user_id?: unknown;
  will_renew?: unknown;
};

/** The RevenueCat scope this API honours (from `RevenueCatOptions`). */
export type GoGoPassTrialReminderScope = {
  acceptedEnvironment: string;
  entitlementId: string;
  productIds: readonly string[];
};

/** Stores that bill the member once the trial ends, as the copy names them. */
export type GoGoPassTrialReminderStore = 'app_store' | 'play_store' | 'web';

export type GoGoPassTrialReminderSkipReason =
  | 'benefits_terminated'
  | 'invalid_identity'
  | 'no_billing_store'
  | 'not_gogopass_subscription'
  | 'not_trial'
  | 'outside_window'
  | 'stale_verification'
  | 'will_not_renew';

export type GoGoPassTrialReminderDecision =
  | {
      send: true;
      /**
       * One per trial: the member plus the subscription's original purchase
       * time (the trial start). Stable across hourly ticks, re-projections and
       * restarts; a later trial on the same account is a new occurrence.
       */
      occurrenceId: string;
      userId: string;
      vars: { endsAt: string; store: GoGoPassTrialReminderStore };
    }
  | { send: false; reason: GoGoPassTrialReminderSkipReason };

function validTime(value: unknown): number | null {
  if (!(value instanceof Date) && typeof value !== 'string') return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function billingStore(value: unknown): GoGoPassTrialReminderStore | null {
  const kind = normalizeGoGoPassStore(value);
  return kind === 'app_store' || kind === 'play_store' || kind === 'web'
    ? kind
    : null;
}

export function decideGoGoPassTrialReminder(
  candidate: GoGoPassTrialReminderCandidate,
  scope: GoGoPassTrialReminderScope,
  now: Date,
): GoGoPassTrialReminderDecision {
  const skip = (
    reason: GoGoPassTrialReminderSkipReason,
  ): GoGoPassTrialReminderDecision => ({ reason, send: false });

  if (
    candidate.source !== 'revenuecat' ||
    candidate.status !== 'active' ||
    candidate.provider_entitlement_id !== scope.entitlementId ||
    typeof candidate.provider_product_id !== 'string' ||
    !scope.productIds.includes(candidate.provider_product_id) ||
    candidate.provider_environment !== scope.acceptedEnvironment
  ) {
    return skip('not_gogopass_subscription');
  }
  if (normalizeGoGoPassPeriodType(candidate.provider_period_type) !== 'trial') {
    return skip('not_trial');
  }
  // Only an explicit `true` means a charge follows. Cancelled during the
  // trial, unknown, or a malformed value: no charge is certain.
  if (candidate.will_renew !== true) return skip('will_not_renew');
  const store = billingStore(candidate.provider_store);
  if (!store) return skip('no_billing_store');
  if (validTime(candidate.benefits_terminated_at) !== null) {
    return skip('benefits_terminated');
  }

  const userId = String(candidate.user_id ?? '').trim();
  const trialStartMs = validTime(candidate.original_purchase_at);
  const endMs = validTime(candidate.end_date);
  if (
    !EXACT_OBJECT_ID_HEX.test(userId) ||
    trialStartMs === null ||
    endMs === null
  ) {
    return skip('invalid_identity');
  }

  const nowMs = now.getTime();
  const verifiedMs = validTime(candidate.last_verified_at);
  if (
    verifiedMs === null ||
    nowMs - verifiedMs > GOGOPASS_TRIAL_REMINDER_MAX_STALENESS_MS
  ) {
    return skip('stale_verification');
  }

  if (
    endMs - nowMs <= GOGOPASS_TRIAL_REMINDER_MIN_LEAD_MS ||
    bangkokDayIndex(nowMs) <
      bangkokDayIndex(endMs) - GOGOPASS_TRIAL_REMINDER_DAYS_BEFORE_END
  ) {
    return skip('outside_window');
  }

  return {
    occurrenceId: `gogopass-trial:${userId.toLowerCase()}:${trialStartMs}`,
    send: true,
    userId: userId.toLowerCase(),
    vars: { endsAt: new Date(endMs).toISOString(), store },
  };
}
