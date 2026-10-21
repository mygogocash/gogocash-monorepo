import type { MobileSession } from "@mobile/auth/session";
import {
  readPdpaConsentHeaders,
  type ConsentIdReader,
} from "@mobile/pdpa/consentHeaders";

// Backend login envelope (POST /auth/log-in | /auth/register) — mirrors the web's
// IResponseLogin (src/interfaces/auth.ts): the GoGoCash JWT in `token` plus the user
// record. Verified live: the endpoint replies "Firebase token is required in
// Authorization header or body", and returns this shape on success.
export type BackendLoginResponse = {
  message?: string;
  token?: string;
  refresh_token?: string;
  is_new_user?: boolean;
  auth_flow?: "login" | "register";
  user?: {
    _id?: string;
    email?: string;
    username?: string;
    country?: string;
    market?: string;
    mobile?: string;
    wallet?: string;
    address?: string;
    birthdate?: string;
    gender?: string;
    id_telegram?: string;
    avatar_url?: string;
    membership_tier?: string;
    provider?: string;
    id_password?: string;
  };
};

export type FirebaseLoginExchangeErrorKind =
  | "account-disabled"
  | "age-attestation"
  | "identity-verification"
  | "phone-link-required"
  | "service-unavailable"
  | "unknown";

const firebaseLoginExchangeMessages: Record<
  FirebaseLoginExchangeErrorKind,
  string
> = {
  "account-disabled": "This account is disabled. Contact support.",
  "age-attestation":
    "Confirm you are at least 20 years of age, then try Google sign-in again.",
  "identity-verification":
    "We couldn't verify this sign-in. Please sign in again.",
  "phone-link-required":
    "This verified phone number must be linked to an existing account.",
  // Same wording as the screen copy for this kind and as the
  // `mobileAuthSignInUnavailable` catalog value — a near-miss would translate on
  // one surface and fall back to English on the other.
  "service-unavailable":
    "Sign-in is temporarily unavailable. Please try again later.",
  unknown: "We couldn't finish signing you in. Please try again.",
};

export class FirebaseLoginExchangeError extends Error {
  constructor(
    public readonly kind: FirebaseLoginExchangeErrorKind,
    public readonly status: number,
    options?: { cause?: unknown },
  ) {
    super(firebaseLoginExchangeMessages[kind], options);
    this.name = "FirebaseLoginExchangeError";
  }
}

export function getFirebaseLoginExchangeErrorKind(
  error: unknown,
): FirebaseLoginExchangeErrorKind | null {
  return error instanceof FirebaseLoginExchangeError ? error.kind : null;
}

export function isPhoneLinkRequiredError(error: unknown): boolean {
  return getFirebaseLoginExchangeErrorKind(error) === "phone-link-required";
}

function toFirebaseLoginExchangeError(
  status: number,
  payload: { code?: unknown; message?: unknown } | undefined,
): FirebaseLoginExchangeError {
  const code = typeof payload?.code === "string" ? payload.code : "";
  const message =
    typeof payload?.message === "string" ? payload.message.toLowerCase() : "";
  const phoneLinkRequired =
    code === "PHONE_LINK_REQUIRED" ||
    code === "EMAIL_LINK_REQUIRED" ||
    (status === 401 &&
      (message.includes("not linked") ||
        message.includes("original method") ||
        (message.includes("link") && message.includes("profile"))));

  if (phoneLinkRequired) {
    return new FirebaseLoginExchangeError("phone-link-required", status);
  }
  if (
    code === "AGE_ATTESTATION_REQUIRED" ||
    (status === 400 && message.includes("age"))
  ) {
    return new FirebaseLoginExchangeError("age-attestation", status);
  }
  if (status === 403) {
    return new FirebaseLoginExchangeError("account-disabled", status);
  }
  if (status === 401) {
    return new FirebaseLoginExchangeError("identity-verification", status);
  }
  if (status === 429 || status >= 500) {
    return new FirebaseLoginExchangeError("service-unavailable", status);
  }
  return new FirebaseLoginExchangeError("unknown", status);
}

// Maps the backend envelope into the persisted mobile session.
export function mapLoginResponseToMobileSession(
  response: BackendLoginResponse,
): MobileSession {
  const token = response.token?.trim();
  if (!token) {
    throw new Error("Backend login response is missing the session token.");
  }

  const user = response.user ?? {};
  const session: MobileSession = {
    access_token: token,
    provider:
      typeof user.provider === "string" && user.provider.trim()
        ? user.provider
        : "firebase",
  };

  const refreshToken = response.refresh_token?.trim();
  if (refreshToken) session.refresh_token = refreshToken;

  if (user._id) session._id = user._id;
  if (user.email) session.email = user.email;
  if (user.username) session.username = user.username;
  if (user.country) session.region = user.country;
  // Server-authoritative launch market (money/quests). Distinct from the
  // display region above, which the user may flip freely while browsing.
  if (user.market) session.market = user.market;
  if (user.mobile) session.mobile = user.mobile;
  const wallet = user.wallet ?? user.address;
  if (wallet) session.wallet = wallet;
  if (user.birthdate) session.birthdate = user.birthdate;
  if (user.gender) session.gender = user.gender;
  if (user.id_telegram) session.id_telegram = user.id_telegram;
  if (user.avatar_url) session.avatar_url = user.avatar_url;
  if (user.membership_tier) session.membership_tier = user.membership_tier;
  if (typeof user.id_password === "string" && user.id_password.trim()) {
    session.has_email_password = true;
  }
  if (typeof response.is_new_user === "boolean")
    session.is_new_user = response.is_new_user;
  if (response.auth_flow) session.auth_flow = response.auth_flow;

  return session;
}

// Exchanges a Firebase ID token for a backend session (web parity: signInFirebase in
// src/lib/services/auth.ts sends the token as a Bearer header AND in the body — the
// backend accepts either; the token never appears in a URL).
export async function exchangeFirebaseIdToken({
  ageAttested,
  apiUrl,
  country,
  fetchImpl = fetch,
  getConsentId,
  idToken,
  intent = "login",
  market,
  referralId,
  termsEvidence,
}: {
  /** Thai majority attestation — required by the API for new registrations. */
  ageAttested?: boolean;
  apiUrl: string;
  country?: string;
  fetchImpl?: typeof fetch;
  getConsentId?: ConsentIdReader;
  idToken: string;
  intent?: "login" | "register";
  /**
   * Launch market from the region picker. Only sent on `register` — the
   * server reads it solely when minting a new account, and an existing
   * user's market must never drift from a login.
   */
  market?: string;
  /**
   * Referrer id captured from the invite link (`auth/pendingReferral`). Only
   * ever sent on `register` — `/auth/log-in` has no referral path, and an
   * existing user signing in must not carry one.
   */
  referralId?: string;
  termsEvidence?: import("@mobile/legal/registrationTermsEvidence").RegistrationTermsEvidence;
}): Promise<MobileSession> {
  const baseUrl = apiUrl.replace(/\/+$/, "");
  const endpoint = intent === "register" ? "register" : "log-in";
  const referral = intent === "register" ? referralId?.trim() : undefined;
  const registrationMarket = intent === "register" ? market?.trim() : undefined;
  const consentHeaders = await readPdpaConsentHeaders(getConsentId);
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/auth/${endpoint}`, {
      body: JSON.stringify({
        token: idToken,
        ...(country ? { country } : {}),
        ...(registrationMarket ? { market: registrationMarket } : {}),
        ...(ageAttested === true ? { age_attested: true } : {}),
        ...(ageAttested === true && termsEvidence ? termsEvidence : {}),
        ...(referral ? { referral_id: referral } : {}),
      }),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
        ...consentHeaders,
      },
      method: "POST",
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    // #2760 — a refused or dropped connection is the API being unavailable,
    // not an unknown sign-in failure: answer the screen's service-unavailable
    // copy and keep the transport error as the cause for error tracking.
    throw new FirebaseLoginExchangeError("service-unavailable", 0, {
      cause: error,
    });
  }

  // A body of JSON `null` (or a non-object) mid-restart must not reach the
  // mapper as-is, where reading `.token` off it would throw a TypeError.
  const parsed: unknown = await response.json().catch(() => null);
  const payload = (
    parsed && typeof parsed === "object" ? parsed : {}
  ) as BackendLoginResponse & {
    code?: string;
    message?: string;
  };
  if (!response.ok) {
    throw toFirebaseLoginExchangeError(response.status, payload);
  }

  return mapLoginResponseToMobileSession(payload);
}
