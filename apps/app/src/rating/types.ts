/** GET /user/rating response (#959 Option A — loyalty rating). */
export type UserRatingResponse = {
  score: number;
  tier: string;
  max_score: number;
  points_to_next: number;
  next_tier: string | null;
  breakdown: {
    conversion_count: number;
    total_spend: number;
    referral_count: number;
    account_age_days: number;
    final_score: number;
  };
  verification: {
    email_verified: boolean;
    phone_verified: boolean;
    profile_complete: boolean;
  };
  monthly: {
    spend: number;
    transactions: number;
  };
};

export function isUserRatingResponse(
  payload: unknown,
): payload is UserRatingResponse {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return false;
  }
  const p = payload as Partial<UserRatingResponse>;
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
