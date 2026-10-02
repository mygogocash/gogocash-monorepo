import {
  type CountryRecord,
  type WithdrawFeeRateLike,
  resolveWithdrawFeeRule,
} from '@gogocash/contracts';

export type WithdrawFeeDiscountMode = 'fixed' | 'percent' | 'waive';

/**
 * Admin-authored per-market fee rule (FeeRate.withdraw_regions) and the
 * FeeRate shape it hangs off.
 *
 * Both shapes AND the precedence between them now live in
 * `@gogocash/contracts` (`market-withdraw.ts`), so the customer app's mirror
 * resolves identically instead of keeping a second, older copy of the rule
 * that could quote a fee this server would not charge (#1905).
 */
export type { WithdrawFeeRateLike } from '@gogocash/contracts';

export type WithdrawFeeCouponLike = {
  _id: string;
  code: string;
  name: string;
  discount_mode: WithdrawFeeDiscountMode;
  discount_value: number;
  currency: string;
  disabled: boolean;
  start_at: Date;
  end_at: Date;
  quantity?: number;
  quantity_used: number;
  unlimited_quantity: boolean;
  usage_per_user: number;
  applies_to: string[];
  min_withdraw_amount?: number;
  /**
   * Daily Rewards coupons are bound to one member (D6/D7). Absent or null on
   * admin-authored coupons, which any member may redeem.
   */
  assigned_user_id?: string | null;
};

/**
 * `coupon_not_owned` is internal only. Every customer-facing path maps it to
 * the same "Coupon code not found." an unknown code gets, so a bearer code
 * bound to another member cannot be told apart from a code that never existed.
 */
export type CouponDiscountFailureReason =
  | 'coupon_not_owned'
  | 'coupon_disabled'
  | 'coupon_not_started'
  | 'coupon_expired'
  | 'coupon_exhausted'
  | 'coupon_user_limit'
  | 'coupon_currency_mismatch'
  | 'coupon_method_mismatch';

export type CouponDiscountResult =
  | {
      ok: true;
      discount: number;
      finalFee: number;
      couponCode: string;
      couponId: string;
      couponName: string;
    }
  | { ok: false; reason: CouponDiscountFailureReason };

export type PreviewFailureReason =
  | 'below_minimum'
  | 'insufficient_balance'
  | 'negative_receive'
  | CouponDiscountFailureReason;

export type WithdrawFeePreviewResult =
  | {
      ok: true;
      available_balance: number;
      min_withdraw: number;
      base_fee: number;
      discount: number;
      final_fee: number;
      you_will_receive: number;
      remaining_cashback: number;
      currency: string;
      coupon?: { code: string; name: string; id: string };
    }
  | { ok: false; reason: PreviewFailureReason };

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) {
    return fallback;
  }
  return n;
}

export function normalizeWithdrawFeeCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Whether `userId` may use `coupon`. An unassigned (admin-authored) coupon is
 * open to every member; an assigned one only to its assignee. A missing or
 * empty `userId` never owns an assigned coupon (fail closed).
 */
export function isWithdrawFeeCouponOwnedBy(
  coupon: { assigned_user_id?: unknown },
  userId: string | null | undefined,
): boolean {
  const assignee = coupon.assigned_user_id;
  if (assignee === undefined || assignee === null) {
    return true;
  }
  if (typeof userId !== 'string' || userId.length === 0) {
    return false;
  }
  return String(assignee) === userId;
}

export function remainingWithdrawFeeCouponUses(
  usagePerUser: number,
  redemptionCount: number,
): number {
  const usage = Number.isFinite(usagePerUser) ? usagePerUser : 0;
  const used = Number.isFinite(redemptionCount) ? redemptionCount : 0;
  return Math.max(0, usage - used);
}

/**
 * Base fee and minimum for a withdrawal.
 *
 * Precedence lives in `@gogocash/contracts` so this server and the customer
 * app's `resolveWithdrawFeeAndMin` mirror cannot disagree about what a member
 * will be charged. Summary (founder decision 2026-08-16, #1905):
 * non-default-market region rule > usd-lane-default > global override >
 * per-currency scalar. Thailand never reads a region rule, which keeps live
 * Thai fees fixed even if a TH row was authored into `withdraw_regions` while
 * it was still unread.
 *
 * `countries` MUST be the live Mongo registry for the `usd-lane-default` step
 * to fire (#2185 Phase 1b). Omitting it falls back to the eight compiled
 * SEEDED_COUNTRIES, which silently drops every registry-only market onto the
 * scalar lane while admin readiness — which does pass the registry — reports
 * `lane-default` and clears the Resume 409.
 */
export function resolveBaseWithdrawFee(
  feeRate: WithdrawFeeRateLike,
  currency: string,
  market?: string,
  countries?: readonly CountryRecord[],
): { baseFee: number; minWithdraw: number; currency: string } {
  const resolved = resolveWithdrawFeeRule(feeRate, currency, market, countries);
  return {
    baseFee: resolved.baseFee,
    minWithdraw: resolved.minWithdraw,
    currency: resolved.currency,
  };
}

function withdrawCurrencyScale(currency: string): number {
  return currency.toUpperCase() === 'THB' ? 100 : 1_000_000;
}

/**
 * A major-unit amount in the currency's minor units (THB satang, else 10^-6).
 * Exported for the Solana rail (contract v0 §6.5), where it is the single
 * permitted float-to-integer conversion; see `solanaMinorFromLedgerThb`.
 */
export function toWithdrawMinorUnits(value: number, currency: string): number {
  return Math.round(value * withdrawCurrencyScale(currency));
}

export function normalizeWithdrawAmount(
  value: number,
  currency: string,
): number {
  return (
    toWithdrawMinorUnits(value, currency) / withdrawCurrencyScale(currency)
  );
}

export function hasWithdrawCurrencyPrecision(
  value: number,
  currency: string,
): boolean {
  if (!Number.isFinite(value)) {
    return false;
  }
  const normalized = normalizeWithdrawAmount(value, currency);
  const tolerance =
    Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(normalized)) * 4;
  return Math.abs(value - normalized) <= tolerance;
}

export function isWithdrawAmountAboveAvailableBalance(input: {
  amount: number;
  availableBalance: number;
  currency: string;
}): boolean {
  if (
    !Number.isFinite(input.amount) ||
    !Number.isFinite(input.availableBalance)
  ) {
    return true;
  }
  return (
    toWithdrawMinorUnits(input.amount, input.currency) >
    toWithdrawMinorUnits(input.availableBalance, input.currency)
  );
}

export function applyWithdrawFeeCouponDiscount(input: {
  baseFee: number;
  currency: string;
  method: string;
  coupon: WithdrawFeeCouponLike;
  userRedemptionCount: number;
  /** The authenticated member (`req.user.sub`); required for assigned coupons. */
  userId?: string | null;
  now?: Date;
}): CouponDiscountResult {
  const now = input.now ?? new Date();
  const coupon = input.coupon;

  // Ownership first: a stranger must learn nothing about the coupon's state.
  if (!isWithdrawFeeCouponOwnedBy(coupon, input.userId)) {
    return { ok: false, reason: 'coupon_not_owned' };
  }
  if (coupon.disabled) {
    return { ok: false, reason: 'coupon_disabled' };
  }
  if (now < coupon.start_at) {
    return { ok: false, reason: 'coupon_not_started' };
  }
  if (now > coupon.end_at) {
    return { ok: false, reason: 'coupon_expired' };
  }
  if (!coupon.unlimited_quantity) {
    // Limited coupons with a missing quantity are treated as exhausted — create
    // paths require quantity, but stale/partial docs must not grant free uses.
    if (
      typeof coupon.quantity !== 'number' ||
      coupon.quantity_used >= coupon.quantity
    ) {
      return { ok: false, reason: 'coupon_exhausted' };
    }
  }
  if (input.userRedemptionCount >= coupon.usage_per_user) {
    return { ok: false, reason: 'coupon_user_limit' };
  }
  if (coupon.currency.toUpperCase() !== input.currency.toUpperCase()) {
    return { ok: false, reason: 'coupon_currency_mismatch' };
  }
  if (!coupon.applies_to.includes(input.method)) {
    return { ok: false, reason: 'coupon_method_mismatch' };
  }

  let discount = 0;
  switch (coupon.discount_mode) {
    case 'fixed':
      discount = asNonNegativeNumber(coupon.discount_value);
      break;
    case 'percent':
      discount =
        (input.baseFee * asNonNegativeNumber(coupon.discount_value)) / 100;
      break;
    case 'waive':
      discount = input.baseFee;
      break;
    default: {
      const _exhaustive: never = coupon.discount_mode;
      return _exhaustive;
    }
  }

  // Money is normalised at the CURRENCY's own scale, never a flat 2dp (#1888).
  // USD here is the stablecoin lane: six decimals, so a 33%-of-0.5 discount is
  // 0.165 and not 0.17.
  discount = normalizeWithdrawAmount(
    Math.min(discount, input.baseFee),
    input.currency,
  );
  const finalFee = normalizeWithdrawAmount(
    Math.max(0, input.baseFee - discount),
    input.currency,
  );

  return {
    ok: true,
    discount,
    finalFee,
    couponCode: normalizeWithdrawFeeCouponCode(coupon.code),
    couponId: String(coupon._id),
    couponName: coupon.name,
  };
}

export function resolveWithdrawFeePreview(input: {
  feeRate: WithdrawFeeRateLike;
  amount: number;
  availableBalance: number;
  currency: string;
  method: string;
  /** User's launch market — selects a FeeRate.withdraw_regions rule. */
  market?: string;
  /** Live country registry; required for the `usd-lane-default` step. */
  countries?: readonly CountryRecord[];
  coupon?: WithdrawFeeCouponLike | null;
  userRedemptionCount?: number;
  /** The authenticated member (`req.user.sub`); required for assigned coupons. */
  userId?: string | null;
  now?: Date;
}): WithdrawFeePreviewResult {
  const amount = asNonNegativeNumber(input.amount);
  const availableBalance = asNonNegativeNumber(input.availableBalance);
  const base = resolveBaseWithdrawFee(
    input.feeRate,
    input.currency,
    input.market,
    input.countries,
  );
  const canonicalAmount = normalizeWithdrawAmount(amount, base.currency);
  const canonicalAvailableBalance = normalizeWithdrawAmount(
    availableBalance,
    base.currency,
  );

  // Before any amount check: a coupon's own minimum must not leak to a member
  // who does not own it.
  if (input.coupon && !isWithdrawFeeCouponOwnedBy(input.coupon, input.userId)) {
    return { ok: false, reason: 'coupon_not_owned' };
  }

  let minWithdraw = base.minWithdraw;
  if (
    input.coupon &&
    typeof input.coupon.min_withdraw_amount === 'number' &&
    input.coupon.min_withdraw_amount > minWithdraw
  ) {
    minWithdraw = input.coupon.min_withdraw_amount;
  }

  if (amount < minWithdraw) {
    return { ok: false, reason: 'below_minimum' };
  }
  if (
    isWithdrawAmountAboveAvailableBalance({
      amount,
      availableBalance,
      currency: base.currency,
    })
  ) {
    return { ok: false, reason: 'insufficient_balance' };
  }

  let discount = 0;
  let finalFee = base.baseFee;
  let couponMeta: { code: string; name: string; id: string } | undefined;

  if (input.coupon) {
    const applied = applyWithdrawFeeCouponDiscount({
      baseFee: base.baseFee,
      currency: base.currency,
      method: input.method,
      coupon: input.coupon,
      userRedemptionCount: input.userRedemptionCount ?? 0,
      userId: input.userId,
      now: input.now,
    });
    if (applied.ok === false) {
      return { ok: false, reason: applied.reason };
    }
    discount = applied.discount;
    finalFee = applied.finalFee;
    couponMeta = {
      code: applied.couponCode,
      name: applied.couponName,
      id: applied.couponId,
    };
  }

  // One formula for this field on every path (#1888). It was previously
  // rounded to 2dp here and normalised at the currency scale on the GoGoPass
  // override path, so the same quote had two values depending on whether a
  // benefit applied.
  const youWillReceive = normalizeWithdrawAmount(
    canonicalAmount - finalFee,
    base.currency,
  );
  if (youWillReceive < 0) {
    return { ok: false, reason: 'negative_receive' };
  }

  return {
    ok: true,
    available_balance: canonicalAvailableBalance,
    min_withdraw: minWithdraw,
    base_fee: base.baseFee,
    discount,
    final_fee: finalFee,
    you_will_receive: youWillReceive,
    remaining_cashback: normalizeWithdrawAmount(
      canonicalAvailableBalance - canonicalAmount,
      base.currency,
    ),
    currency: base.currency,
    ...(couponMeta ? { coupon: couponMeta } : {}),
  };
}
