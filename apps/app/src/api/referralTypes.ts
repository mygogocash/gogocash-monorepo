// Backend DTO for GET /point/referral-list (FirebaseAuthGuard): a bare array of
// Point docs (action: "referral") with `referral_id` populated.
//
// The API now projects that populate to `_id username` (#2211), so this type
// matches the wire exactly rather than describing a wider payload we chose to
// ignore. It used to hand back whole user documents — email and mobile included
// — with the mapper masking them afterwards, which protected nobody: the data
// had already crossed the wire and through any proxy log.
//
// The mapper keeps its mask as defence in depth, not as the only defence.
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
