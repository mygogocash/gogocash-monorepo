/** Customer GET /user/rating — loyalty My Rating Score (#959 Option A). */
export type UserRatingTierName =
  | "Bronze"
  | "Silver"
  | "Gold"
  | "Platinum"
  | "none"
  | string;

export type UserRatingResponse = {
  score: number;
  tier: UserRatingTierName;
  max_score: number;
  points_to_next: number;
  next_tier: UserRatingTierName | null;
  breakdown: {
    conversion_count: number;
    total_spend: number;
    referral_count: number;
    account_age_days: number;
    weighted_conversion: number;
    weighted_spend: number;
    weighted_referral: number;
    weighted_age: number;
    raw_total: number;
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
