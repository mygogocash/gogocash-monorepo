/**
 * GoGoPass value preview wire contract:
 * `GET /customer-billing/gogopass/value-preview`.
 *
 * The personal value card on the paywall reads: "In the last 90 days GoGoPass
 * would have saved you ฿X in withdrawal fees and added N Quest points." Both
 * figures come from the member's own history on the server. The rules that
 * keep the card truthful live here, so the API and every client apply the
 * same ones:
 *
 * - Money is integer satang. Points are integers. They are never added
 *   together and never converted into each other.
 * - The server answers `{ preview: null }` when there is nothing real to show
 *   (short history, no value, GoGoPass off, outside Thailand). A client hides
 *   the card; it never renders "saved ฿0".
 * - Nothing is extrapolated. The window is exactly what the server reports
 *   (`windowDays`, `windowStartAt`, `windowEndAt`).
 */

export type GoGoPassValuePreview = {
  currency: "THB";
  /** Integer >= 0. Quest awards in the window the +20% boost would have added points to. */
  questAwardCount: number;
  /** Integer points >= 0: floor(award x 20%) per award, summed. Never shown as baht. */
  questBonusPoints: number;
  /** Positive integer. Length of the history window the figures cover. */
  windowDays: number;
  /** ISO time the window ends (the server's computation time; cached up to 24h). */
  windowEndAt: string;
  /** ISO time the window starts. */
  windowStartAt: string;
  /**
   * Integer satang >= 0: min(fee, ฿20) over settled Thai baht withdrawals in
   * the window, at most 2 per membership-month.
   */
  withdrawFeeSavingsSatang: number;
  /** Integer >= 0. Withdrawals that would have been fee-waived. */
  withdrawFeeWaiverCount: number;
};

export type GoGoPassValuePreviewResponse = {
  preview: GoGoPassValuePreview | null;
};

const DAYS_PER_BILLING_MONTH = 30;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isDateString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

function parsePreview(value: unknown): GoGoPassValuePreview | null | undefined {
  if (!isRecord(value)) return undefined;
  const {
    currency,
    questAwardCount,
    questBonusPoints,
    windowDays,
    windowEndAt,
    windowStartAt,
    withdrawFeeSavingsSatang,
    withdrawFeeWaiverCount,
  } = value;
  if (
    currency !== "THB" ||
    !isCount(questAwardCount) ||
    !isCount(questBonusPoints) ||
    !isCount(windowDays) ||
    windowDays === 0 ||
    !isDateString(windowEndAt) ||
    !isDateString(windowStartAt) ||
    !isCount(withdrawFeeSavingsSatang) ||
    !isCount(withdrawFeeWaiverCount) ||
    // A saving always comes from at least one waived withdrawal and a bonus
    // from at least one boosted award; anything else is not a real history.
    withdrawFeeSavingsSatang > 0 !== withdrawFeeWaiverCount > 0 ||
    questBonusPoints > 0 !== questAwardCount > 0
  ) {
    return undefined;
  }
  if (withdrawFeeSavingsSatang === 0 && questBonusPoints === 0) return null;
  return {
    currency,
    questAwardCount,
    questBonusPoints,
    windowDays,
    windowEndAt,
    windowStartAt,
    withdrawFeeSavingsSatang,
    withdrawFeeWaiverCount,
  };
}

/**
 * Validates a value-preview response and returns a checked copy without
 * unknown fields. Returns `null` for a malformed payload (treat it as "no
 * card"). A zero-value preview is normalized to `{ preview: null }`.
 */
export function parseGoGoPassValuePreviewResponse(
  payload: unknown,
): GoGoPassValuePreviewResponse | null {
  if (!isRecord(payload) || !("preview" in payload)) return null;
  if (payload.preview === null) return { preview: null };
  const preview = parsePreview(payload.preview);
  return preview === undefined ? null : { preview };
}

/**
 * Whether the paywall may say the savings are "more than the monthly price":
 * true only when the average monthly withdrawal-fee saving over the window
 * reaches the store's monthly price. Quest points never count toward it.
 *
 * `monthlyPriceSatang` is the store product price in integer satang (for
 * example `Math.round(product.price * 100)`), and `priceCurrency` its currency
 * code. Anything but a positive integer THB price returns false.
 */
export function isGoGoPassValuePreviewAboveMonthlyPrice(
  preview: GoGoPassValuePreview,
  monthlyPriceSatang: number,
  priceCurrency: string,
): boolean {
  if (
    priceCurrency.trim().toUpperCase() !== preview.currency ||
    !Number.isSafeInteger(monthlyPriceSatang) ||
    monthlyPriceSatang <= 0 ||
    !isCount(preview.withdrawFeeSavingsSatang) ||
    !isCount(preview.windowDays) ||
    preview.windowDays === 0
  ) {
    return false;
  }
  // savings / (windowDays / 30) >= price, in integers.
  return (
    preview.withdrawFeeSavingsSatang * DAYS_PER_BILLING_MONTH >=
    monthlyPriceSatang * preview.windowDays
  );
}
