/** Customer GET /user/rating — loyalty My Rating Score (#959 Option A). */
export type UserRatingTierName =
  | "Bronze"
  | "Silver"
  | "Gold"
  | "Platinum"
  | "none"
  | string;

/**
 * One rung of the tier ladder (#1426).
 *
 * `benefit_keys` are STABLE IDENTIFIERS, not display copy. The API deliberately
 * withholds its per-tier `benefits` prose: that text is admin-authored in Mongo
 * and therefore outside the app's build-time translation catalog, so 5 of the 7
 * seeded values would render English to Thai members. The API owns which benefits
 * a tier grants; the client owns how they read.
 */
export type UserRatingTier = {
  name: UserRatingTierName;
  min_score: number;
  max_score: number;
  /** Hex, e.g. "#CD7F32". */
  color: string;
  benefit_keys: string[];
};

export type UserRatingResponse = {
  score: number;
  tier: UserRatingTierName;
  max_score: number;
  points_to_next: number;
  next_tier: UserRatingTierName | null;
  /**
   * Optional because an API older than #1426 does not send it. Clients must
   * degrade to no ladder rather than throwing.
   */
  tiers?: UserRatingTier[];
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
