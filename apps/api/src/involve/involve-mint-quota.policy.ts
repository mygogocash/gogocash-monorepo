/**
 * #2258 Plan C — Involve /deeplink/generate quota circuit breaker.
 *
 * Pure policy: no Nest, no Mongo. Floors are a shared pool, not exclusive
 * buckets. Rationing starts only above the high-water mark so spare capacity
 * never sits idle.
 */

export const INVOLVE_MINT_QUOTA_RATIONED_CODE = 'INVOLVE_MINT_QUOTA_RATIONED';

export const INVOLVE_MINT_QUOTA_RATIONED_MESSAGE =
  "This month's cashback-link budget for new shops is used up. Shops you already activated still work. Use one of those, or come back next month.";

export type InvolveMintQuotaTier = 'new' | 'regular' | 'top';

export type InvolveMintQuotaPolicy = {
  readonly cap: number;
  readonly windowDays: number;
  readonly warnPct: number;
  readonly highWaterPct: number;
  readonly floorPct: Readonly<Record<InvolveMintQuotaTier, number>>;
};

const DEFAULT_POLICY: InvolveMintQuotaPolicy = {
  cap: 1000,
  windowDays: 30,
  warnPct: 70,
  highWaterPct: 85,
  floorPct: { regular: 55, new: 25, top: 20 },
};

function readPositiveInt(
  raw: string | undefined,
  fallback: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

export function readInvolveMintQuotaPolicy(
  env: NodeJS.Dict<string> = process.env,
): InvolveMintQuotaPolicy {
  return {
    cap: readPositiveInt(
      env.INVOLVE_MINT_QUOTA_CAP,
      DEFAULT_POLICY.cap,
      1_000_000,
    ),
    windowDays: readPositiveInt(
      env.INVOLVE_MINT_QUOTA_WINDOW_DAYS,
      DEFAULT_POLICY.windowDays,
      90,
    ),
    warnPct: readPositiveInt(
      env.INVOLVE_MINT_QUOTA_WARN_PCT,
      DEFAULT_POLICY.warnPct,
      100,
    ),
    highWaterPct: readPositiveInt(
      env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT,
      DEFAULT_POLICY.highWaterPct,
      100,
    ),
    floorPct: {
      regular: readPositiveInt(
        env.INVOLVE_MINT_QUOTA_FLOOR_REGULAR_PCT,
        DEFAULT_POLICY.floorPct.regular,
        100,
      ),
      new: readPositiveInt(
        env.INVOLVE_MINT_QUOTA_FLOOR_NEW_PCT,
        DEFAULT_POLICY.floorPct.new,
        100,
      ),
      top: readPositiveInt(
        env.INVOLVE_MINT_QUOTA_FLOOR_TOP_PCT,
        DEFAULT_POLICY.floorPct.top,
        100,
      ),
    },
  };
}

/**
 * Brand count INCLUDING the mint about to happen.
 * 1 → new, 2–4 → regular, 5+ → top. Matches the demand table on #2258.
 */
export function classifyInvolveMintTier(
  brandCountIncludingThisMint: number,
): InvolveMintQuotaTier {
  if (brandCountIncludingThisMint <= 1) return 'new';
  if (brandCountIncludingThisMint <= 4) return 'regular';
  return 'top';
}

/** Start of the rolling window `InvolveMintQuotaService` counts mints in. */
export function involveMintQuotaWindowStart(
  policy: InvolveMintQuotaPolicy,
  now: Date = new Date(),
): Date {
  return new Date(now.getTime() - policy.windowDays * 24 * 60 * 60 * 1000);
}

/**
 * Links still available in the window. A cap of 0 is the service's uncapped
 * setting (`assertAllows` returns without refusing), so headroom is unlimited.
 */
export function involveMintQuotaHeadroom(
  policy: InvolveMintQuotaPolicy,
  used: number,
): { capped: boolean; left: number } {
  if (policy.cap <= 0) {
    return { capped: false, left: Number.POSITIVE_INFINITY };
  }
  return { capped: true, left: Math.max(0, policy.cap - used) };
}

/** Whether `left` can pay for `members` new page mints. Uncapped always can. */
export function involveMintQuotaCovers(
  headroom: { capped: boolean; left: number },
  members: number,
): boolean {
  if (!headroom.capped) return true;
  return headroom.left >= members;
}

export function involveMintQuotaWarns(args: {
  policy: InvolveMintQuotaPolicy;
  usedTotal: number;
}): boolean {
  if (args.policy.cap <= 0) return false;
  return args.usedTotal >= (args.policy.cap * args.policy.warnPct) / 100;
}

export function shouldRationInvolveMint(args: {
  policy: InvolveMintQuotaPolicy;
  usedTotal: number;
  usedByTier: Readonly<Record<InvolveMintQuotaTier, number>>;
  thisTier: InvolveMintQuotaTier;
}): boolean {
  const { policy, usedTotal, usedByTier, thisTier } = args;
  if (policy.cap <= 0) return false;
  if (usedTotal < (policy.cap * policy.highWaterPct) / 100) return false;

  const floorUnits: Record<InvolveMintQuotaTier, number> = {
    new: (policy.cap * policy.floorPct.new) / 100,
    regular: (policy.cap * policy.floorPct.regular) / 100,
    top: (policy.cap * policy.floorPct.top) / 100,
  };
  const unmet = (tier: InvolveMintQuotaTier): number =>
    Math.max(0, floorUnits[tier] - usedByTier[tier]);

  // A tier that has not yet received its floor is never the one we refuse.
  if (unmet(thisTier) > 0) return false;

  const othersUnmet = (['new', 'regular', 'top'] as const)
    .filter((tier) => tier !== thisTier)
    .reduce((sum, tier) => sum + unmet(tier), 0);
  const remainingAfterThis = policy.cap - usedTotal - 1;
  return remainingAfterThis < othersUnmet;
}
