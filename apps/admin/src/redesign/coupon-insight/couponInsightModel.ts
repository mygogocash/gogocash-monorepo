import type { CouponInsightRedemption } from "@/lib/api/couponInsightsApi";

import type { StatusTone } from "../ui/statusTones";

/** A whole count with thousands separators, the same on every machine. */
export function countWords(value: number): string {
  return Number.isFinite(value)
    ? Math.trunc(value).toLocaleString("en-US")
    : "0";
}

/**
 * The server sends the copy rate already as a percentage with one decimal
 * (`coupon-insights.service.ts`: copies / views × 100, `toFixed(1)`), so it
 * is printed as it came, never multiplied again.
 */
export function copyRateWords(rate: number): string {
  return Number.isFinite(rate) ? `${rate.toFixed(1)}%` : "0.0%";
}

/** The only status the API sends today is `redeemed`, drawn as Confirmed. */
export function redemptionStatus(row: CouponInsightRedemption): {
  label: string;
  tone: StatusTone;
} {
  return row.status === "redeemed"
    ? { label: "Confirmed", tone: "positive" }
    : { label: String(row.status), tone: "neutral" };
}

/** The API's own rule (`RecordCouponRedemptionDto`): 3 to 128 safe characters. */
const REFERENCE_PATTERN = /^[A-Za-z0-9._:-]{3,128}$/;

export function referenceProblem(reference: string): string | null {
  return REFERENCE_PATTERN.test(reference.trim())
    ? null
    : "Use 3 to 128 letters, digits, dots, dashes, underscores or colons.";
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Now on the admin's own clock, as a datetime-local input reads it. The list
 * shows each use on the viewer's clock too (the kit's timestamps), so the
 * time typed is the time shown.
 */
export function nowInputValue(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/**
 * The confirmation from the server's answer: a new use, or one it already had.
 * `recorded` only says whether a new activity row went in. It says nothing of
 * the Usage total, which is the larger of the legacy `quantity_used` and the
 * tracked count (`coupon-insights.service.ts`), so these words never claim
 * how usage moved (#7483 review).
 */
export function recordedWords(recorded: boolean, reference: string): string {
  return recorded
    ? `Redemption ${reference} recorded.`
    : `Redemption ${reference} was already recorded; nothing was added.`;
}
