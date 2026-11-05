/**
 * Platform-fee commission math.
 *
 * The user-facing commission is the raw partner rate reduced by the platform
 * fee (raw × (1 − fee/100)), cut to 2 decimals, never rounded (#3106; the
 * shared `cutMoney2`). `reverse` recovers the raw from a stored net so the raw
 * input can be re-populated when an offer loads. The fee % comes from Fee
 * Structure (`ResponseFee.system`); 30 is only the fallback when no configured
 * rate is available.
 */
import { cutMoney2 } from "@gogocash/contracts";

export const DEFAULT_PLATFORM_FEE_PERCENT = 30;

/**
 * Fee Structure's fee as a screen holds it (`useSystemFeePercent()`):
 * `isFallback` when the 30% default stands in for it, `isPending` until this
 * screen's own read has answered (#5538).
 */
export type SystemFeePercent = {
  feePercent: number;
  isFallback: boolean;
  isPending: boolean;
};

/** #5527, #5538: what a screen shows while Fee Structure has not answered. */
export const FEE_STRUCTURE_LOADING = "Loading the fee structure.";

/**
 * #5525: what a screen says when Fee Structure's read failed and no earlier
 * answer stands in for it, so the fee would only be the 30% fallback.
 */
export const FEE_STRUCTURE_FAILED = "Fee structure did not load.";

/**
 * #5525: why the 30% fallback stands in for Fee Structure's fee: it has not
 * answered yet, its read failed with no earlier answer, or it answered with
 * no usable fee.
 */
export type FeeFallbackReason = "loading" | "failed" | "unusable";

/**
 * #5512, #5527, #5538: what a screen says when the 30% fallback stands in for
 * Fee Structure's fee. #5525: in words true for the reason; a screen that
 * does not tell the reasons apart says it has not loaded.
 */
export function feeFallbackText(
  feePercent: number,
  reason: FeeFallbackReason = "loading",
): string {
  if (reason === "failed") {
    return `Fee structure did not load, so ${feePercent}% is used.`;
  }
  if (reason === "unusable") {
    return `Fee structure has no usable fee, so ${feePercent}% is used.`;
  }
  return `Fee structure has not loaded, so ${feePercent}% is used.`;
}

export const THIRTY_PERCENT_FEE_NET_FACTOR = 0.7;

/** User-facing percent with at most 2 decimal digits (0.29, 5.6, 7), cut. */
export function formatPercentAmount(n: number): string {
  if (!Number.isFinite(n)) return "";
  return String(cutMoney2(n));
}

/** Fee % → net factor (e.g. 30 → 0.7). Non-finite / out-of-range fees fall back to the 30% default. */
function netFactorForFee(feePercent: number): number {
  const fee =
    Number.isFinite(feePercent) && feePercent >= 0 && feePercent < 100
      ? feePercent
      : DEFAULT_PLATFORM_FEE_PERCENT;
  return 1 - fee / 100;
}

/** raw → net (raw minus the platform fee), cut to 2 decimals (#3106). */
export function applyPlatformFee(raw: number, feePercent: number): number {
  return cutMoney2(raw * netFactorForFee(feePercent));
}

/**
 * net → raw, the inverse of {@link applyPlatformFee}: the smallest 2-decimal
 * raw rate whose cut net is `net`. It goes up to the next hundredth rather
 * than cutting, because a cut raw can land below the stored net once the fee
 * is taken again (8 at 10% would show 8.88, and 8.88 × 0.9 cuts to 7.99), and
 * an admin re-typing the shown raw would then save a lower rate. This is the
 * inverse of the money rule, not a rounding of money. Same float guard as
 * `cutMoney2`.
 */
export function reversePlatformFee(net: number, feePercent: number): number {
  const raw = net / netFactorForFee(feePercent);
  if (!Number.isFinite(raw)) return 0;
  const minor = Math.ceil(Number((raw * 100).toFixed(6)));
  return minor === 0 ? 0 : minor / 100;
}

/** raw → net at the default 30% fee (legacy fixed-fee call sites). */
export function applyThirtyPercentFee(raw: number): number {
  return applyPlatformFee(raw, DEFAULT_PLATFORM_FEE_PERCENT);
}

/** net → raw, the inverse of {@link applyThirtyPercentFee}. */
export function reverseThirtyPercentFee(net: number): number {
  return reversePlatformFee(net, DEFAULT_PLATFORM_FEE_PERCENT);
}

/**
 * Reconcile the raw-% display and the stored net when the Fee Structure rate
 * resolves asynchronously. If the admin authored the raw this session
 * (typed / partner-synced), the RAW is ground truth: recompute the stored net
 * with the real fee — otherwise a net baked at the 30% fallback would be
 * saved while the UI shows a different, correct-looking number. If the raw
 * was only seeded from the stored net, the NET is ground truth: re-derive the
 * raw display (a passive open must never rewrite stored economics).
 */
export function reconcileCommissionOnFeeChange(args: {
  rawEdited: boolean;
  raw: string;
  storedNet: number | null | undefined;
  feePercent: number;
}): { raw: string; storedNet: number | null } {
  if (args.rawEdited) {
    const n = Number(args.raw);
    return {
      raw: args.raw,
      storedNet:
        args.raw.trim() === "" || !Number.isFinite(n)
          ? null
          : applyPlatformFee(n, args.feePercent),
    };
  }
  return {
    raw:
      args.storedNet != null
        ? String(reversePlatformFee(args.storedNet, args.feePercent))
        : "",
    storedNet: args.storedNet ?? null,
  };
}
