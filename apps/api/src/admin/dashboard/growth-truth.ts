/**
 * Server-side growth metrics ("growth_truth") — growth plan M1 item 3.
 *
 * STATUS: every definition in this file is PROPOSED, FOUNDER SIGN-OFF PENDING.
 * The block exists so the founder can sign definitions against a working
 * readout instead of a document. Do not treat these numbers as contractual
 * until the sign-off lands; the block says so about itself via
 * `definitions_status`.
 *
 * Proposed definitions (implemented exactly, deviations flagged inline):
 *
 * - registered_users: count of `users` excluding `disabled: true` (the only
 *   deletion/disable flag the schema declares).
 * - MAU: distinct users with observable activity in the trailing 30 days,
 *   where activity = a deeplink mint or click, an attributed conversion
 *   (`user_id` present), a point-ledger write, or a withdrawal request.
 *   HONESTY RULE: this UNDERCOUNTS browse-only members — no request log
 *   exists, so a member who only opened the app leaves no trace in any
 *   consulted collection. The block states this in `activity_basis`.
 *   FLAG FOR SIGN-OFF: the proposal wrote the deeplink leg as
 *   "deeplinks.createdAt in window"; the implementation also counts a
 *   click on a previously minted link (click_date entry in window) so that
 *   MAU can never be smaller than monthly_shoppers, which counts clickers.
 * - monthly_shoppers: distinct users with a deeplink click OR an attributed
 *   conversion in the trailing 30 days. Conversions use the dashboard's
 *   commercial scope (quest synthetic rewards excluded) — a quest payout is
 *   activity, not shopping.
 * - d30_retention: of users created 30-37 days ago (a 7-day cohort), the
 *   share with activity (same basis as MAU) in the last 7 days. A cohort
 *   under {@link D30_MIN_COHORT_SIZE} returns null with reason
 *   'cohort_too_small' — never a misleading percentage at n=12.
 *
 * All queries are cheap against production shapes: conversions filter on the
 * indexed `datetime_conversion_1`, deeplinks (~1.3k docs) and the point /
 * withdraw collections are small and already scanned wholesale by the
 * existing insights aggregations. PostHog is deliberately not involved.
 */

export const GROWTH_TRUTH_CACHE_KEY = 'admin:dashboard:growth-truth:v1';

/** 10 minutes, in milliseconds (cache-manager v7 TTLs are milliseconds). */
export const GROWTH_TRUTH_CACHE_TTL_MS = 10 * 60 * 1000;

/** Below this cohort size a retention percentage is noise, not signal. */
export const D30_MIN_COHORT_SIZE = 50;

export const GROWTH_ACTIVITY_COLLECTIONS = [
  'deeplinks',
  'conversions',
  'points',
  'withdraws',
] as const;

const GROWTH_ACTIVITY_NOTE =
  'Activity means an observable write: a deeplink mint or click, an ' +
  'attributed conversion, a point-ledger write, or a withdrawal request. ' +
  'No request log exists, so browse-only members leave no trace and MAU ' +
  'and D30 retention undercount them.';

const MS_DAY = 86_400_000;

type DateWindow = { from: Date; to: Date };

export type GrowthTruthWindows = {
  /** Trailing 30 days ending now — MAU and monthly_shoppers window. */
  trailing30d: DateWindow;
  /** Trailing 7 days ending now — the retention activity window. */
  last7d: DateWindow;
  /** Users created in [now-37d, now-30d) form the D30 cohort. */
  d30Cohort: DateWindow;
};

export type GrowthTruthBlock = {
  definitions_status: 'proposed_founder_signoff_pending';
  computed_at: string;
  window: { from: string; to: string };
  registered_users: number;
  mau: number;
  monthly_shoppers: number;
  d30_retention: {
    cohort_from: string;
    cohort_to: string;
    cohort_size: number;
    retained: number | null;
    rate_pct: number | null;
    reason: 'cohort_too_small' | null;
  };
  activity_basis: {
    collections: readonly string[];
    note: string;
  };
  cache_ttl_seconds: number;
};

export function growthTruthWindows(now: Date): GrowthTruthWindows {
  return {
    trailing30d: { from: new Date(now.getTime() - 30 * MS_DAY), to: now },
    last7d: { from: new Date(now.getTime() - 7 * MS_DAY), to: now },
    d30Cohort: {
      from: new Date(now.getTime() - 37 * MS_DAY),
      to: new Date(now.getTime() - 30 * MS_DAY),
    },
  };
}

/**
 * Normalizes distinct() results (ObjectIds in production, strings in tests)
 * into one deduplicated string set. Null-ish entries are dropped rather than
 * minted into a phantom "null" user.
 */
export function distinctIdSet(groups: readonly unknown[][]): Set<string> {
  const ids = new Set<string>();
  for (const group of groups) {
    for (const id of group) {
      if (id != null) ids.add(String(id));
    }
  }
  return ids;
}

export function buildGrowthTruthBlock(input: {
  now: Date;
  windows: GrowthTruthWindows;
  registeredUsers: number;
  cohortUserIds: readonly string[];
  activeUserIds30d: ReadonlySet<string>;
  monthlyShopperIds30d: ReadonlySet<string>;
  activeUserIds7d: ReadonlySet<string>;
}): GrowthTruthBlock {
  const cohortSize = input.cohortUserIds.length;
  const cohortTooSmall = cohortSize < D30_MIN_COHORT_SIZE;
  const retained = cohortTooSmall
    ? null
    : input.cohortUserIds.filter((id) => input.activeUserIds7d.has(id)).length;
  const ratePct =
    retained == null ? null : Math.round((retained / cohortSize) * 1000) / 10;
  return {
    definitions_status: 'proposed_founder_signoff_pending',
    computed_at: input.now.toISOString(),
    window: {
      from: input.windows.trailing30d.from.toISOString(),
      to: input.windows.trailing30d.to.toISOString(),
    },
    registered_users: input.registeredUsers,
    mau: input.activeUserIds30d.size,
    monthly_shoppers: input.monthlyShopperIds30d.size,
    d30_retention: {
      cohort_from: input.windows.d30Cohort.from.toISOString(),
      cohort_to: input.windows.d30Cohort.to.toISOString(),
      cohort_size: cohortSize,
      retained,
      rate_pct: ratePct,
      reason: cohortTooSmall ? 'cohort_too_small' : null,
    },
    activity_basis: {
      collections: [...GROWTH_ACTIVITY_COLLECTIONS],
      note: GROWTH_ACTIVITY_NOTE,
    },
    cache_ttl_seconds: GROWTH_TRUTH_CACHE_TTL_MS / 1000,
  };
}
