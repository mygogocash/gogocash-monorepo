// Backend DTO for GET /user/profile (FirebaseAuthGuard; returns the raw user
// doc, no envelope). Shape verified against the live staging response
// (2026-06-12): Mongo omits unset fields entirely, so everything a fresh
// phone-OTP user lacks (username, wallet, membership_tier, email, mobile) is
// optional. Only fields the mobile app consumes are typed; PII the app never
// renders (email, mobile, id_firebase, …) passes through untyped on purpose.
export type UserProfileResponse = {
  _id: string;
  provider: string;
  country?: string;
  city?: string;
  credit_tier?: string;
  id_card?: string;
  legal_address?: string;
  membership_tier?: string;
  passport?: string;
  state?: string;
  username?: string;
  zip?: string;
  /**
   * Self-declared birth date, stored as ISO YYYY-MM-DD (admin edits the same field with an
   * <input type="date">). Doubles as the persisted PDPA age verification — see
   * `resolveStoredAgeVerification`.
   */
  birthdate?: string;
  /** Stored media ref or absolute URL for the profile photo. */
  avatar_url?: string;
  /** Wallet balance as the backend stores it (string or number). */
  wallet?: string | number;
  /**
   * Set while an account deletion is pending. The backend schedules an
   * anonymizing purge 30 days out and both fields are cleared by
   * `POST /user/account-deletion/cancel`, so their presence is what tells the
   * app to offer cancellation during the grace window.
   *
   * Mongo omits unset fields, so absent means "no deletion pending".
   */
  deletion_requested_at?: string | null;
  deletion_scheduled_for?: string | null;
};

export type ProfileResourceStatus =
  | "disabled"
  | "empty"
  | "error"
  | "loading"
  | "offline"
  | "ready";

/** When the user has a backend session, the profile hub can render from session fields even if GET /user/profile fails. */
export function isProfileResourceBlocking(
  status: ProfileResourceStatus,
  hasSession: boolean,
): boolean {
  if (status === "disabled") {
    return true;
  }

  if (hasSession) {
    return false;
  }

  return status !== "ready";
}

/** Narrow an unknown backend payload to the raw user doc. */
export function isUserProfileResponse(payload: unknown): payload is UserProfileResponse {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return false;
  }
  const candidate = payload as { _id?: unknown; provider?: unknown };
  return typeof candidate._id === "string" && typeof candidate.provider === "string";
}
