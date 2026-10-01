import { ApiError } from "@mobile/api/client";
import type { MintFallbackReason } from "@mobile/api/affiliateDeeplink";
import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";

/**
 * #2163 — once freeze/inactivation is noticed, leave the shop page.
 * Staying on Shop Now lets the member disappoint themselves again.
 */
export const FROZEN_SHOP_HOME_HREF = "/";

export const FROZEN_SHOP_COPY =
  "This shop is not offering cashback tracking right now.";

export function merchantHttpStatus(error: unknown): number | undefined {
  return error instanceof ApiError ? error.status : undefined;
}

export function inactiveShopShouldReturnHome(input: {
  merchantStatus: CustomerAccountResourceStatus;
  merchantHttpStatus?: number;
}): boolean {
  if (input.merchantStatus === "empty") return true;
  return (
    input.merchantStatus === "error" && input.merchantHttpStatus === 404
  );
}

/**
 * Only the cases where retrying Shop Now cannot work and the brand/page
 * should not stay interactive: inactivated offer, or the permanent
 * `provider_started` 503 fence.
 */
export function frozenTrackingShouldReturnHome(
  reason: MintFallbackReason | null | undefined,
  status?: number,
): boolean {
  if (reason === "offer_unavailable") return true;
  // #2254 — the same treatment. This reason was carved out of
  // `offer_unavailable` so the product-destination backstop could be counted
  // separately; the member's experience was not meant to move with it, and a
  // retry is just as useless here.
  if (reason === "destination_mismatch") return true;
  if (reason === "quota_rationed") return true;
  // #3041 — `maintenance` never returns home, whatever its status: the window
  // ends in minutes and the member keeps the shop with a retry. Only the bare
  // `server_error` 503 is the fence.
  return reason === "server_error" && status === 503;
}
