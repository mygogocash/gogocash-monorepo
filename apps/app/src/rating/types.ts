/**
 * GET /user/rating response (#959 Option A — loyalty rating).
 *
 * #1426 — this file used to hand-maintain its own copy of the response shape,
 * which had silently drifted: it declared 5 of the API's 10 `breakdown` fields
 * (missing weighted_conversion, weighted_spend, weighted_referral, weighted_age
 * and raw_total). Meanwhile packages/contracts already carried a byte-accurate
 * declaration that NOTHING imported. Three mirrors, one of them right, none of
 * them wired.
 *
 * Now re-exported from the shared package so there is a single source of truth
 * and the drift class cannot come back. Do not redeclare the shape here — extend
 * packages/contracts/src/user-rating.ts instead.
 */
export type {
  UserRatingResponse,
  UserRatingTier,
  UserRatingTierName,
} from "@gogocash/contracts";

import type { UserRatingResponse, UserRatingTier } from "@gogocash/contracts";

function isTier(value: unknown): value is UserRatingTier {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Partial<UserRatingTier>;
  return (
    typeof t.name === "string" &&
    typeof t.min_score === "number" &&
    typeof t.max_score === "number" &&
    Array.isArray(t.benefit_keys) &&
    t.benefit_keys.every((key) => typeof key === "string")
  );
}

export function isUserRatingResponse(
  payload: unknown,
): payload is UserRatingResponse {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return false;
  }
  const p = payload as Partial<UserRatingResponse>;
  // `tiers` is validated when present but never required: an API older than
  // #1426 omits it, and failing the guard here would drop the WHOLE payload to
  // null and silently fall the screen back to the hardcoded demo (see
  // useUserRating -> mapRatingToViewModel(null)). A malformed ladder must cost
  // the ladder, not the member's real score.
  if (p.tiers !== undefined && (!Array.isArray(p.tiers) || !p.tiers.every(isTier))) {
    return false;
  }
  return (
    typeof p.score === "number" &&
    typeof p.tier === "string" &&
    typeof p.max_score === "number" &&
    typeof p.verification === "object" &&
    p.verification !== null &&
    typeof p.monthly === "object" &&
    p.monthly !== null
  );
}
