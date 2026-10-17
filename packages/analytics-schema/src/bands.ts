/**
 * Bucket a money amount into a coarse range for analytics.
 *
 * PDPA-safe by design: exact withdraw/payout amounts are never sent to
 * PostHog — only the band. Non-finite or negative inputs collapse to
 * 'unknown' so a raw value can't leak through an unexpected path.
 */
export function amountBand(amount: number | null | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    return "unknown";
  }
  if (amount < 100) return "0-100";
  if (amount < 500) return "100-500";
  if (amount < 1000) return "500-1000";
  if (amount < 5000) return "1000-5000";
  return "5000+";
}

/**
 * Bucket a lifetime points total into a coarse range for person profiles.
 *
 * Same PDPA rule as amountBand: never send an exact point balance to PostHog.
 * Upper bands are wider than money bands because point totals grow faster.
 */
export function pointsBand(points: number | null | undefined): string {
  if (typeof points !== "number" || !Number.isFinite(points) || points < 0) {
    return "unknown";
  }
  if (points < 100) return "0-100";
  if (points < 500) return "100-500";
  if (points < 1000) return "500-1000";
  if (points < 5000) return "1000-5000";
  if (points < 25000) return "5000-25000";
  return "25000+";
}

/**
 * Bucket predicted / lifetime LTV (THB-equivalent) for person profiles.
 *
 * Mirrors amountBand thresholds so cashback and LTV stay joinable in funnels.
 */
export function ltvBand(ltv: number | null | undefined): string {
  return amountBand(ltv);
}

/**
 * Coarse referrer cohort for Ads/GA properties.
 *
 * Distinct id already identifies the referrer in PostHog; this band is a
 * 16-bucket property so destinations that mirror event props never need a
 * second subject's id. Never return the raw id.
 */
export function referrerCohortBand(
  referrerId: string | null | undefined,
): string {
  if (typeof referrerId !== "string") return "unknown";
  const hex = referrerId.trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  if (!hex) return "unknown";
  return `r${hex.slice(-1)}`;
}

/**
 * Bucket a search query length for analytics.
 *
 * Never send the raw search string — only a coarse length band so funnels
 * can still segment empty / short / long queries without capturing PII.
 */
export function queryLengthBand(
  length: number | null | undefined,
): string {
  if (typeof length !== "number" || !Number.isFinite(length) || length < 0) {
    return "unknown";
  }
  if (length === 0) return "0";
  if (length <= 2) return "1-2";
  if (length <= 5) return "3-5";
  if (length <= 10) return "6-10";
  if (length <= 20) return "11-20";
  return "21+";
}

/**
 * Unread-count bands for the Activity tab's Messages segment and the "GoGoCash updates" feed
 * (`chat_hub_opened`, `updates_feed_opened`). The exact count is never sent.
 */
export const UNREAD_COUNT_BANDS = ["0", "1", "2-5", "6+", "unknown"] as const;

export type UnreadCountBand = (typeof UNREAD_COUNT_BANDS)[number];

/**
 * Bucket an unread count as 0 / 1 / 2-5 / 6+. Non-finite or negative input
 * (e.g. the summary has not loaded) collapses to "unknown".
 */
export function unreadCountBand(
  count: number | null | undefined,
): UnreadCountBand {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
    return "unknown";
  }
  if (count < 1) return "0";
  if (count < 2) return "1";
  if (count <= 5) return "2-5";
  return "6+";
}

/**
 * Support-message length bands (`support_message_sent.length_band`). The
 * message text itself never reaches analytics — only this band. "500+" means
 * more than 500 characters.
 */
export const SUPPORT_MESSAGE_LENGTH_BANDS = [
  "1-20",
  "21-100",
  "101-500",
  "500+",
  "unknown",
] as const;

export type SupportMessageLengthBand =
  (typeof SUPPORT_MESSAGE_LENGTH_BANDS)[number];

/**
 * Bucket a sent support message's character count. A sent text message is
 * never empty (the API rejects it), so 0, negative or non-finite input
 * collapses to "unknown" instead of a band that would be untrue.
 */
export function supportMessageLengthBand(
  length: number | null | undefined,
): SupportMessageLengthBand {
  if (typeof length !== "number" || !Number.isFinite(length) || length < 1) {
    return "unknown";
  }
  if (length <= 20) return "1-20";
  if (length <= 100) return "21-100";
  if (length <= 500) return "101-500";
  return "500+";
}
