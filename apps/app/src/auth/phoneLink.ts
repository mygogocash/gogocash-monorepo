import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";

export type PhoneLinkErrorCode =
  | "AUTH_SERVICE_UNAVAILABLE"
  | "CURRENT_PHONE_MISMATCH"
  | "CURRENT_PHONE_PROOF_REQUIRED"
  | "NO_CURRENT_PHONE"
  | "PHONE_ALREADY_LINKED"
  | "PHONE_LINK_FAILED"
  | "PHONE_VERIFICATION_REQUIRED"
  | "SESSION_REAUTH_REQUIRED"
  /** #3670: the server asks "confirm it's you" before a first phone. */
  | "ADD_PHONE_PROOF_REQUIRED"
  /** #3670: no proof counts for this member; support confirms it is them. */
  | "SUPPORT_REQUIRED";

const PHONE_LINK_ERROR_MESSAGES: Record<PhoneLinkErrorCode, string> = {
  AUTH_SERVICE_UNAVAILABLE: "Phone verification service is unavailable.",
  CURRENT_PHONE_MISMATCH:
    "The code was not for the phone number on this account.",
  CURRENT_PHONE_PROOF_REQUIRED:
    "Changing the phone number needs a code to the current number first.",
  NO_CURRENT_PHONE: "This account has no verified phone number to confirm.",
  PHONE_ALREADY_LINKED: "This phone number cannot be linked to this account.",
  PHONE_LINK_FAILED: "The verified phone number could not be linked.",
  PHONE_VERIFICATION_REQUIRED: "A fresh phone verification code is required.",
  SESSION_REAUTH_REQUIRED:
    "Your sign-in session is required to link this phone number.",
  ADD_PHONE_PROOF_REQUIRED:
    "For your security, confirm it's you first, then try again.",
  SUPPORT_REQUIRED:
    "For your safety, our support team will confirm it's you before you add a phone number.",
};

export class PhoneLinkError extends Error {
  readonly code: PhoneLinkErrorCode;
  readonly status: number | undefined;

  constructor(code: PhoneLinkErrorCode, status?: number) {
    super(PHONE_LINK_ERROR_MESSAGES[code]);
    this.name = "PhoneLinkError";
    this.code = code;
    this.status = status;
  }
}

type LinkVerifiedPhoneArgs = {
  apiUrl: string;
  backendAccessToken: string;
  firebaseIdToken: string;
  /**
   * #3665 — the proof from proveCurrentPhone. The server needs it only when
   * the account already has a verified phone and this token is for a
   * different number; adding a first phone sends none.
   */
  reauthProof?: string;
  fetchImpl?: typeof fetch;
};

export type LinkVerifiedPhoneResult = {
  mobile?: string;
};

/**
 * Platforms that can send the add-phone code (#332 web, #3669 phone apps).
 * Web sends it with the Firebase JS SDK; iOS and Android send it with
 * @react-native-firebase/auth (nativePhoneAuth). Each path ends in
 * linkVerifiedPhone, which uses the stored backend session to attach the
 * number to the account that is already signed in. A binary that cannot reach
 * the native module fails the send with the "native-sdk-unavailable" copy.
 */
const PROFILE_PHONE_LINK_PLATFORMS: ReadonlySet<string> = new Set([
  "android",
  "ios",
  "web",
]);

export function isProfilePhoneLinkSupported(platform: string): boolean {
  return PROFILE_PHONE_LINK_PLATFORMS.has(platform);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getResponseCode(payload: unknown): string {
  return isRecord(payload) && typeof payload.code === "string"
    ? payload.code
    : "";
}

function getResponseMessage(payload: unknown): string {
  if (!isRecord(payload) || typeof payload.message !== "string") {
    return "";
  }
  return payload.message.toLowerCase();
}

function isAlreadyLinkedResponse(status: number, payload: unknown): boolean {
  if (status === 409) {
    return true;
  }
  if (status !== 400) {
    return false;
  }

  const message = getResponseMessage(payload);
  return (
    message.includes("already") &&
    (message.includes("link") || message.includes("use"))
  );
}

function isPhoneVerificationResponse(
  status: number,
  payload: unknown,
): boolean {
  if (status !== 400 && status !== 401) {
    return false;
  }

  const message = getResponseMessage(payload);
  return (
    message.includes("phone verification") ||
    (message.includes("verify") &&
      message.includes("phone") &&
      message.includes("code"))
  );
}

/**
 * Links a Firebase-verified phone credential to the currently authenticated
 * backend user. The backend JWT identifies the existing account; the Firebase
 * ID token proves ownership of the phone. Neither credential is put in the URL.
 */
export async function linkVerifiedPhone({
  apiUrl,
  backendAccessToken,
  firebaseIdToken,
  reauthProof,
  fetchImpl = fetch,
}: LinkVerifiedPhoneArgs): Promise<LinkVerifiedPhoneResult> {
  const storedToken = backendAccessToken.trim();
  if (!storedToken) {
    throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
  }

  const phoneCredential = firebaseIdToken.trim();
  if (!phoneCredential) {
    throw new PhoneLinkError("PHONE_LINK_FAILED");
  }

  const normalizedApiUrl = apiUrl.trim().replace(/\/+$/, "");
  if (!normalizedApiUrl) {
    throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE");
  }

  const proof = reauthProof?.trim();

  try {
    const response = await fetchImpl(`${normalizedApiUrl}/auth/firebase`, {
      body: JSON.stringify(
        proof
          ? { idToken: phoneCredential, reauth_proof: proof }
          : { idToken: phoneCredential },
      ),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    reportMaintenancePauseFromResponse(response);
    const payload = await response.json().catch(() => null);

    if (!response.ok) {
      // #3670: a first phone asks for step 1 or for support (only while a
      // server switch is on). Read here, not through addSignInProof, which
      // imports this file.
      const code = getResponseCode(payload);
      if (response.status === 400 && code === "ADD_PHONE_PROOF_REQUIRED") {
        throw new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", response.status);
      }
      if (response.status === 400 && code === "SUPPORT_REQUIRED") {
        throw new PhoneLinkError("SUPPORT_REQUIRED", response.status);
      }
      if (getResponseCode(payload) === "CURRENT_PHONE_PROOF_REQUIRED") {
        throw new PhoneLinkError(
          "CURRENT_PHONE_PROOF_REQUIRED",
          response.status,
        );
      }
      if (isAlreadyLinkedResponse(response.status, payload)) {
        throw new PhoneLinkError("PHONE_ALREADY_LINKED", response.status);
      }
      if (isPhoneVerificationResponse(response.status, payload)) {
        throw new PhoneLinkError(
          "PHONE_VERIFICATION_REQUIRED",
          response.status,
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw new PhoneLinkError("SESSION_REAUTH_REQUIRED", response.status);
      }
      if (response.status === 429 || response.status >= 500) {
        throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
      }
      throw new PhoneLinkError("PHONE_LINK_FAILED", response.status);
    }

    const user =
      isRecord(payload) && isRecord(payload.user) ? payload.user : null;
    const mobile =
      user && typeof user.mobile === "string" ? user.mobile : undefined;
    return mobile ? { mobile } : {};
  } catch (error) {
    if (error instanceof PhoneLinkError) {
      throw error;
    }
    throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
}

type ProveCurrentPhoneArgs = {
  apiUrl: string;
  backendAccessToken: string;
  /** Firebase ID token from a code sent moments ago to the CURRENT number. */
  firebaseIdToken: string;
  fetchImpl?: typeof fetch;
};

export type ProveCurrentPhoneResult = {
  reauthProof: string;
  expiresAt?: string;
};

/**
 * #3665 step 1 of changing a phone number: trade a fresh code to the current
 * number for a short-lived, single-use proof, which linkVerifiedPhone then
 * passes as `reauthProof`. Keep the proof in memory only; never store or log
 * it, and never put it in a URL.
 */
export async function proveCurrentPhone({
  apiUrl,
  backendAccessToken,
  firebaseIdToken,
  fetchImpl = fetch,
}: ProveCurrentPhoneArgs): Promise<ProveCurrentPhoneResult> {
  const storedToken = backendAccessToken.trim();
  if (!storedToken) {
    throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
  }

  const phoneCredential = firebaseIdToken.trim();
  if (!phoneCredential) {
    throw new PhoneLinkError("PHONE_VERIFICATION_REQUIRED");
  }

  const normalizedApiUrl = apiUrl.trim().replace(/\/+$/, "");
  if (!normalizedApiUrl) {
    throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE");
  }

  try {
    const response = await fetchImpl(`${normalizedApiUrl}/auth/reauth/phone`, {
      body: JSON.stringify({ idToken: phoneCredential }),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    reportMaintenancePauseFromResponse(response);
    const payload = await response.json().catch(() => null);

    if (!response.ok) {
      const code = getResponseCode(payload);
      if (code === "NO_CURRENT_PHONE") {
        throw new PhoneLinkError("NO_CURRENT_PHONE", response.status);
      }
      if (code === "CURRENT_PHONE_MISMATCH") {
        throw new PhoneLinkError("CURRENT_PHONE_MISMATCH", response.status);
      }
      if (
        code === "FRESH_PHONE_CODE_REQUIRED" ||
        isPhoneVerificationResponse(response.status, payload)
      ) {
        throw new PhoneLinkError(
          "PHONE_VERIFICATION_REQUIRED",
          response.status,
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw new PhoneLinkError("SESSION_REAUTH_REQUIRED", response.status);
      }
      if (response.status === 429 || response.status >= 500) {
        throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
      }
      throw new PhoneLinkError("PHONE_LINK_FAILED", response.status);
    }

    const reauthProof =
      isRecord(payload) && typeof payload.reauth_proof === "string"
        ? payload.reauth_proof.trim()
        : "";
    if (!reauthProof) {
      throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
    }
    const expiresAt =
      isRecord(payload) && typeof payload.expires_at === "string"
        ? payload.expires_at
        : undefined;
    return expiresAt ? { expiresAt, reauthProof } : { reauthProof };
  } catch (error) {
    if (error instanceof PhoneLinkError) {
      throw error;
    }
    throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
}

/**
 * #3665: the signed-in account's id and phone number, from GET /user/profile
 * with the stored session. It reads only `_id`, `verified_phone_e164` and
 * `mobile`, the verified number first as the server's own rule does
 * (apps/api auth/current-phone.ts), and nothing here logs them. A mobile of the
 * text "undefined" is no number.
 */
export async function readAccountPhone(input: {
  apiUrl: string;
  backendAccessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accountId: string; phone: string }> {
  const storedToken = input.backendAccessToken.trim();
  if (!storedToken) throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
  const apiUrl = input.apiUrl.trim().replace(/\/+$/, "");
  if (!apiUrl) throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE");
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(`${apiUrl}/user/profile`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${storedToken}`,
      },
      method: "GET",
    });
  } catch {
    throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
  const payload = await response.json().catch(() => null);
  const text = (name: string) =>
    isRecord(payload) && typeof payload[name] === "string"
      ? String(payload[name]).trim()
      : "";
  const accountId = text("_id");
  if (!response.ok || !accountId) {
    throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
  }
  const mobile = text("mobile");
  return {
    accountId,
    phone: text("verified_phone_e164") || (mobile === "undefined" ? "" : mobile),
  };
}

/**
 * #3665 screen copy for each change-phone refusal, in English; the Personal
 * Information pop-up passes it through `tc()`. Every entry reads in Thai and
 * Vietnamese (the mobile overlay).
 */
export const PHONE_CHANGE_ERROR_COPY: Record<PhoneLinkErrorCode, string> = {
  AUTH_SERVICE_UNAVAILABLE:
    "We couldn't change your phone number right now. Please try again.",
  CURRENT_PHONE_MISMATCH:
    "This number is not the verified number on your account. Contact support to change it.",
  CURRENT_PHONE_PROOF_REQUIRED:
    "For your security, confirm the code sent to your current number again.",
  NO_CURRENT_PHONE:
    "This account has no verified phone number yet. Verify a number instead.",
  PHONE_ALREADY_LINKED:
    "This phone number is already linked to another account. Use a different number.",
  PHONE_LINK_FAILED:
    "We couldn't change your phone number right now. Please try again.",
  PHONE_VERIFICATION_REQUIRED:
    "That code is invalid or expired. Check the code or request a new one.",
  SESSION_REAUTH_REQUIRED:
    "Your sign-in session expired. Sign in again, then change your phone number.",
  ADD_PHONE_PROOF_REQUIRED:
    "For your security, confirm it's you first, then try again.",
  SUPPORT_REQUIRED:
    "For your safety, our support team will confirm it's you before you add a phone number.",
};
