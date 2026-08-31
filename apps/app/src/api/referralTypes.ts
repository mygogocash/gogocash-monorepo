// Backend DTO for GET /point/referral-list (FirebaseAuthGuard): a bare array
// of Point docs (action: "referral") with `referral_id` populated as a FULL
// user doc — the backend leaks referred users' PII (email/mobile), so the
// mobile mapper is the privacy boundary. Only safe fields are typed.
export type ReferralPointUser = {
  _id?: string;
  username?: string;
};

export type ReferralPointRecord = {
  _id?: string;
  createdAt?: string;
  point?: number;
  referral_id?: ReferralPointUser | string | null;
  /**
   * "add" | "remove" are ledger rows. "pending" is synthetic: a friend who
   * joined but has not verified a phone yet, so the base referral is withheld
   * (#1060 Phase 5). Before this existed such a friend did not appear at all,
   * making a working invite look identical to one nobody ever used.
   */
  type?: string;
};

/** Narrow an unknown backend payload to the bare referral point list. */
export function isReferralPointList(payload: unknown): payload is ReferralPointRecord[] {
  return Array.isArray(payload);
}
