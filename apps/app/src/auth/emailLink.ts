import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { readAddRouteStepUp } from "@mobile/auth/addSignInProof";

export type EmailLinkErrorCode =
  | "ADD_SIGN_IN_PROOF_REQUIRED"
  | "AUTH_SERVICE_UNAVAILABLE"
  | "CURRENT_EMAIL_MISMATCH"
  | "CURRENT_EMAIL_PROOF_REQUIRED"
  | "CURRENT_PASSWORD_MISMATCH"
  | "EMAIL_ALREADY_LINKED"
  | "EMAIL_INVALID"
  | "EMAIL_LINK_FAILED"
  | "EMAIL_OTP_COOLDOWN"
  | "EMAIL_OTP_EXPIRED"
  | "EMAIL_OTP_INVALID"
  | "EMAIL_UNCHANGED"
  | "EMAIL_VERIFICATION_REQUIRED"
  | "FRESH_EMAIL_CODE_REQUIRED"
  | "FRESH_PASSWORD_SIGN_IN_REQUIRED"
  | "NEW_EMAIL_CODE_REQUIRED"
  | "NEW_EMAIL_PASSWORD_REQUIRED"
  | "NO_CURRENT_EMAIL"
  | "PROOF_METHOD_NOT_AVAILABLE"
  | "SESSION_REAUTH_REQUIRED"
  | "SUPPORT_REQUIRED"
  | "TERMS_REACCEPTANCE_REQUIRED";

const EMAIL_LINK_ERROR_MESSAGES: Record<EmailLinkErrorCode, string> = {
  AUTH_SERVICE_UNAVAILABLE: "Email verification service is unavailable.",
  CURRENT_EMAIL_MISMATCH: "The code was not for the email on this account.",
  CURRENT_EMAIL_PROOF_REQUIRED:
    "Changing the email needs a fresh check that it is you first.",
  CURRENT_PASSWORD_MISMATCH: "The password was not for this account.",
  EMAIL_ALREADY_LINKED:
    "This email is already linked to another account. Sign in with that account or use a different email.",
  EMAIL_INVALID: "Please enter a valid email address.",
  EMAIL_LINK_FAILED: "The verified email could not be linked.",
  EMAIL_UNCHANGED: "The new email is the one already on this account.",
  FRESH_EMAIL_CODE_REQUIRED: "A fresh code to the current email is required.",
  FRESH_PASSWORD_SIGN_IN_REQUIRED:
    "A fresh sign-in with the password is required.",
  NEW_EMAIL_CODE_REQUIRED: "A fresh code to the new email is required.",
  NEW_EMAIL_PASSWORD_REQUIRED:
    "A password login for the new email is required.",
  NO_CURRENT_EMAIL: "This account has no verified email to change.",
  EMAIL_OTP_COOLDOWN:
    "A code was just sent. Wait a moment before asking for another one.",
  EMAIL_OTP_EXPIRED: "That code has expired. Send a new one.",
  EMAIL_OTP_INVALID: "That code is wrong. Check the digits and try again.",
  EMAIL_VERIFICATION_REQUIRED:
    "Verify this email with a new code before creating the password.",
  SESSION_REAUTH_REQUIRED:
    "Your sign-in session is required to link this email.",
  ADD_SIGN_IN_PROOF_REQUIRED:
    "For your security, confirm it's you first, then try again.",
  PROOF_METHOD_NOT_AVAILABLE:
    "This way can't confirm it's you right now. Choose another way.",
  SUPPORT_REQUIRED:
    "For your safety, our support team will confirm it's you before you add a new way to sign in.",
  TERMS_REACCEPTANCE_REQUIRED:
    "Review and accept the updated Terms of Service first, then try again.",
};

export class EmailLinkError extends Error {
  readonly code: EmailLinkErrorCode;
  readonly status: number | undefined;
  /** Present on EMAIL_OTP_COOLDOWN: how long until another code may be sent. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    code: EmailLinkErrorCode,
    status?: number,
    retryAfterSeconds?: number,
  ) {
    super(EMAIL_LINK_ERROR_MESSAGES[code]);
    this.name = "EmailLinkError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * The server's send cooldown, worded as "Please wait N second(s) …".
 *
 * A cooldown is not a failure, and flattening it into one is why the screen used
 * to say "could not send the email code" when the truth was "you already have a
 * code, wait a moment" — an answer that names no way forward for someone whose
 * first code went to spam.
 */
const OTP_COOLDOWN_SECONDS_PATTERN = /\bwait\s+(\d{1,3})\s+second/i;

function readCooldownSeconds(payload: unknown): number | null {
  if (!isRecord(payload) || typeof payload.message !== "string") {
    return null;
  }
  const seconds = OTP_COOLDOWN_SECONDS_PATTERN.exec(payload.message)?.[1];
  return seconds ? Number(seconds) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getResponseMessage(payload: unknown): string {
  if (!isRecord(payload) || typeof payload.message !== "string") {
    return "";
  }
  return payload.message.toLowerCase();
}

export async function requestEmailOtp(input: {
  apiUrl: string;
  email: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const response = await (input.fetchImpl ?? fetch)(
    `${input.apiUrl.replace(/\/+$/, "")}/auth/email/request-otp`,
    {
      body: JSON.stringify({ email: input.email.trim().toLowerCase() }),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      method: "POST",
    },
  );
  reportMaintenancePauseFromResponse(response);
  if (!response.ok && response.status !== 201) {
    if (response.status >= 500 || response.status === 429) {
      throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
    }
    const payload = await response.json().catch(() => null);
    const cooldownSeconds = readCooldownSeconds(payload);
    if (cooldownSeconds !== null) {
      throw new EmailLinkError(
        "EMAIL_OTP_COOLDOWN",
        response.status,
        cooldownSeconds,
      );
    }
    // #3664: the server's IsEmail refuses `a@b.c`, which the app's shape check lets through.
    if (
      response.status === 400 &&
      getResponseMessage(payload).includes("valid email address")
    ) {
      throw new EmailLinkError("EMAIL_INVALID", response.status);
    }
    throw new EmailLinkError("EMAIL_LINK_FAILED", response.status);
  }
}

export async function verifyEmailOtp(input: {
  apiUrl: string;
  email: string;
  otp: string;
  fetchImpl?: typeof fetch;
}): Promise<{ tempToken: string }> {
  const response = await (input.fetchImpl ?? fetch)(
    `${input.apiUrl.replace(/\/+$/, "")}/auth/email/verify-otp`,
    {
      body: JSON.stringify({
        email: input.email.trim().toLowerCase(),
        otp: input.otp.trim(),
      }),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      method: "POST",
    },
  );
  reportMaintenancePauseFromResponse(response);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    // #3664: a rate limit or an outage is not an expired code.
    if (response.status === 429 || response.status >= 500) {
      throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
    }
    // #2217 — a wrong code and an expired one need opposite next steps.
    // The API already splits them (401 vs 400 expired); do not flatten them
    // back into one sentence here. Other 400s (lockout, spent-code budget)
    // keep the generic "verify again" copy.
    if (response.status === 401) {
      throw new EmailLinkError("EMAIL_OTP_INVALID", response.status);
    }
    if (
      response.status === 400 &&
      /expired|not found/i.test(getResponseMessage(payload))
    ) {
      throw new EmailLinkError("EMAIL_OTP_EXPIRED", response.status);
    }
    throw new EmailLinkError("EMAIL_VERIFICATION_REQUIRED", response.status);
  }
  const tempToken =
    isRecord(payload) && typeof payload.temp_token === "string"
      ? payload.temp_token
      : "";
  if (!tempToken) {
    throw new EmailLinkError("EMAIL_VERIFICATION_REQUIRED");
  }
  return { tempToken };
}

export async function linkEmailPassword(input: {
  apiUrl: string;
  backendAccessToken: string;
  firebaseIdToken: string;
  tempToken: string;
  /** #4417: the `email_password_link` proof, sent only after the server asked for it. */
  reauthProof?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ email?: string }> {
  const storedToken = input.backendAccessToken.trim();
  const reauthProof = input.reauthProof?.trim() ?? "";
  if (!storedToken) {
    throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
  }
  const response = await (input.fetchImpl ?? fetch)(
    `${input.apiUrl.replace(/\/+$/, "")}/auth/link/email-password`,
    {
      body: JSON.stringify({
        idToken: input.firebaseIdToken,
        ...(reauthProof ? { reauth_proof: reauthProof } : {}),
        temp_token: input.tempToken,
      }),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${storedToken}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    },
  );
  reportMaintenancePauseFromResponse(response);
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    // #4417: the link asks for step 1 or for support (only while a server switch is on).
    const stepUp = readAddRouteStepUp(response.status, payload);
    if (stepUp === "STEP_UP_REQUIRED") {
      throw new EmailLinkError("ADD_SIGN_IN_PROOF_REQUIRED", response.status);
    }
    if (stepUp === "SUPPORT_REQUIRED") {
      throw new EmailLinkError("SUPPORT_REQUIRED", response.status);
    }
    const message = getResponseMessage(payload);
    if (response.status === 409 || message.includes("already linked")) {
      throw new EmailLinkError("EMAIL_ALREADY_LINKED", response.status);
    }
    if (response.status === 401 || response.status === 403) {
      throw new EmailLinkError("SESSION_REAUTH_REQUIRED", response.status);
    }
    throw new EmailLinkError("EMAIL_LINK_FAILED", response.status);
  }
  const user =
    isRecord(payload) && isRecord(payload.user) ? payload.user : null;
  const email = user && typeof user.email === "string" ? user.email : undefined;
  return email ? { email } : {};
}

// ── Change email (#3664) ─────────────────────────────────────────────────────
//
// The owner-approved three steps (design canvas v200, look B):
//   1. confirm it is you: proveCurrentEmail (a code to the CURRENT email, via
//      requestEmailOtp + verifyEmailOtp) or provePasswordForEmailChange (a
//      fresh Firebase sign-in with the account's password);
//   2. type the new email;
//   3. a code to the NEW email (requestEmailOtp + verifyEmailOtp), then
//      changeEmail with the step-1 proof. A member who signs in with email and
//      password also sends a Firebase password login for the new address
//      (registerWithEmail(newEmail, samePassword)), so sign-in moves with it.
//
// The proof is single-use and lasts 10 minutes. Keep it in memory only; never
// store or log it, and never put it in a URL. The screens are
// ProfileInfoEmailChangeSheet; its button stays hidden until
// PROFILE_INFO_CHANGE_READY.email is turned on.

/**
 * Screen copy for each change-email refusal, in English; screens pass it
 * through `tc()`. Every entry has Thai and Vietnamese in the mobile overlay.
 */
export const EMAIL_CHANGE_ERROR_COPY: Record<EmailLinkErrorCode, string> = {
  AUTH_SERVICE_UNAVAILABLE:
    "We couldn't change your email right now. Please try again.",
  CURRENT_EMAIL_MISMATCH:
    "That code was for a different email. Use the code we sent to the email on this account.",
  CURRENT_EMAIL_PROOF_REQUIRED:
    "For your security, confirm it's you again with your password or a code to your current email.",
  CURRENT_PASSWORD_MISMATCH:
    "That password is for a different account. Enter the password you use to sign in to this one.",
  EMAIL_ALREADY_LINKED:
    "This email is already linked to another account. Use a different email.",
  EMAIL_INVALID: "Please enter a valid email address.",
  EMAIL_LINK_FAILED:
    "We couldn't change your email right now. Please try again.",
  EMAIL_OTP_COOLDOWN:
    "A code was just sent. Wait a moment before asking for another one.",
  EMAIL_OTP_EXPIRED: "That code has expired. Send a new one.",
  EMAIL_OTP_INVALID: "That code is wrong. Check the digits and try again.",
  EMAIL_UNCHANGED: "This is already your email. Enter a different one.",
  EMAIL_VERIFICATION_REQUIRED: "That code has expired. Send a new one.",
  FRESH_EMAIL_CODE_REQUIRED:
    "That code has expired. Send a new code to your current email.",
  FRESH_PASSWORD_SIGN_IN_REQUIRED:
    "Enter your password again to confirm it's you.",
  NEW_EMAIL_CODE_REQUIRED:
    "The code for your new email has expired. Send a new one.",
  NEW_EMAIL_PASSWORD_REQUIRED:
    "Enter your password again so you can sign in with your new email.",
  NO_CURRENT_EMAIL:
    "This account has no verified email yet. Add an email from Profile instead.",
  SESSION_REAUTH_REQUIRED:
    "Your sign-in session expired. Sign in again, then change your email.",
  ADD_SIGN_IN_PROOF_REQUIRED:
    "For your security, confirm it's you first, then try again.",
  PROOF_METHOD_NOT_AVAILABLE:
    "This way can't confirm it's you right now. Choose another way.",
  SUPPORT_REQUIRED:
    "For your safety, our support team will confirm it's you before you change your email.",
  TERMS_REACCEPTANCE_REQUIRED:
    "Review and accept the updated Terms of Service first, then try again.",
};

const EMAIL_CHANGE_SERVER_CODES: ReadonlySet<string> =
  new Set<EmailLinkErrorCode>([
    "CURRENT_EMAIL_MISMATCH",
    "CURRENT_EMAIL_PROOF_REQUIRED",
    "CURRENT_PASSWORD_MISMATCH",
    "EMAIL_ALREADY_LINKED",
    "EMAIL_UNCHANGED",
    "FRESH_EMAIL_CODE_REQUIRED",
    "FRESH_PASSWORD_SIGN_IN_REQUIRED",
    "NEW_EMAIL_CODE_REQUIRED",
    "NEW_EMAIL_PASSWORD_REQUIRED",
    "NO_CURRENT_EMAIL",
    "PROOF_METHOD_NOT_AVAILABLE",
    "SUPPORT_REQUIRED",
  ]);

function getResponseCode(payload: unknown): string {
  return isRecord(payload) && typeof payload.code === "string"
    ? payload.code
    : "";
}

/** One refusal from the change-email routes, read by its `code`. */
function emailChangeError(status: number, payload: unknown): EmailLinkError {
  const code = getResponseCode(payload);
  // The Terms guard on these routes (428 TERMS_REACCEPTANCE_REQUIRED): the
  // remedy is the Terms, not another try.
  if (status === 428 || code === "TERMS_REACCEPTANCE_REQUIRED") {
    return new EmailLinkError("TERMS_REACCEPTANCE_REQUIRED", status);
  }
  if (EMAIL_CHANGE_SERVER_CODES.has(code)) {
    return new EmailLinkError(code as EmailLinkErrorCode, status);
  }
  if (status === 409) return new EmailLinkError("EMAIL_ALREADY_LINKED", status);
  if (status === 401 || status === 403) {
    return new EmailLinkError("SESSION_REAUTH_REQUIRED", status);
  }
  if (status === 429 || status >= 500) {
    return new EmailLinkError("AUTH_SERVICE_UNAVAILABLE", status);
  }
  return new EmailLinkError("EMAIL_LINK_FAILED", status);
}

async function postEmailChange(input: {
  apiUrl: string;
  backendAccessToken: string;
  path: string;
  body: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<unknown> {
  const storedToken = input.backendAccessToken.trim();
  if (!storedToken) {
    throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
  }
  const apiUrl = input.apiUrl.trim().replace(/\/+$/, "");
  if (!apiUrl) {
    throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
  try {
    const response = await (input.fetchImpl ?? fetch)(
      `${apiUrl}${input.path}`,
      {
        body: JSON.stringify(input.body),
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${storedToken}`,
          "Content-Type": "application/json",
        },
        method: "POST",
      },
    );
    reportMaintenancePauseFromResponse(response);
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw emailChangeError(response.status, payload);
    }
    return payload;
  } catch (error) {
    if (error instanceof EmailLinkError) throw error;
    throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
}

export type EmailChangeProof = { reauthProof: string; expiresAt?: string };

function readProof(payload: unknown): EmailChangeProof {
  const reauthProof =
    isRecord(payload) && typeof payload.reauth_proof === "string"
      ? payload.reauth_proof.trim()
      : "";
  if (!reauthProof) {
    throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
  const expiresAt =
    isRecord(payload) && typeof payload.expires_at === "string"
      ? payload.expires_at
      : undefined;
  return expiresAt ? { expiresAt, reauthProof } : { reauthProof };
}

/** #3664 step 1 with a code to the current email: its verifyEmailOtp temp token. */
export async function proveCurrentEmail(input: {
  apiUrl: string;
  backendAccessToken: string;
  tempToken: string;
  fetchImpl?: typeof fetch;
}): Promise<EmailChangeProof> {
  const tempToken = input.tempToken.trim();
  if (!tempToken) {
    throw new EmailLinkError("FRESH_EMAIL_CODE_REQUIRED");
  }
  return readProof(
    await postEmailChange({
      apiUrl: input.apiUrl,
      backendAccessToken: input.backendAccessToken,
      body: { temp_token: tempToken },
      fetchImpl: input.fetchImpl,
      path: "/auth/reauth/email",
    }),
  );
}

/**
 * #3664 step 1 with the account's password: the ID token from a Firebase
 * sign-in made moments ago (signInWithEmail(currentEmail, password)).
 */
export async function provePasswordForEmailChange(input: {
  apiUrl: string;
  backendAccessToken: string;
  firebaseIdToken: string;
  fetchImpl?: typeof fetch;
}): Promise<EmailChangeProof> {
  const idToken = input.firebaseIdToken.trim();
  if (!idToken) {
    throw new EmailLinkError("FRESH_PASSWORD_SIGN_IN_REQUIRED");
  }
  return readProof(
    await postEmailChange({
      apiUrl: input.apiUrl,
      backendAccessToken: input.backendAccessToken,
      body: { idToken },
      fetchImpl: input.fetchImpl,
      path: "/auth/reauth/password",
    }),
  );
}

/**
 * #3664 step 3: spend the step-1 proof with the new email's verifyEmailOtp
 * temp token. `firebaseIdToken` is the password login for the new address;
 * required when the account signs in with email and password.
 * #4430 item 2: the answer also carries `token` and `refresh_token`, a fresh
 * backend pair for this device (the server ended every other session); it is
 * returned only when both are present.
 */
export async function changeEmail(input: {
  apiUrl: string;
  backendAccessToken: string;
  reauthProof: string;
  tempToken: string;
  firebaseIdToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  email?: string;
  session?: { accessToken: string; refreshToken: string };
}> {
  const reauthProof = input.reauthProof.trim();
  if (!reauthProof) {
    throw new EmailLinkError("CURRENT_EMAIL_PROOF_REQUIRED");
  }
  const tempToken = input.tempToken.trim();
  if (!tempToken) {
    throw new EmailLinkError("NEW_EMAIL_CODE_REQUIRED");
  }
  const idToken = input.firebaseIdToken?.trim() ?? "";
  const payload = await postEmailChange({
    apiUrl: input.apiUrl,
    backendAccessToken: input.backendAccessToken,
    body: idToken
      ? { idToken, reauth_proof: reauthProof, temp_token: tempToken }
      : { reauth_proof: reauthProof, temp_token: tempToken },
    fetchImpl: input.fetchImpl,
    path: "/auth/email/change",
  });
  const user =
    isRecord(payload) && isRecord(payload.user) ? payload.user : null;
  const email = user && typeof user.email === "string" ? user.email : undefined;
  // #4430 item 2: only a whole pair counts; an older API that sends none
  // leaves this device's session as it is.
  const accessToken =
    isRecord(payload) && typeof payload.token === "string"
      ? payload.token.trim()
      : "";
  const refreshToken =
    isRecord(payload) && typeof payload.refresh_token === "string"
      ? payload.refresh_token.trim()
      : "";
  return {
    ...(email ? { email } : {}),
    ...(accessToken && refreshToken
      ? { session: { accessToken, refreshToken } }
      : {}),
  };
}

/**
 * #3664: the signed-in account's id and email, from GET /user/profile with the
 * stored session. It reads only `_id` and `email`, and nothing here logs them.
 * An email of the text "undefined" is no email.
 */
export async function readAccountEmail(input: {
  apiUrl: string;
  backendAccessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accountId: string; email: string }> {
  const storedToken = input.backendAccessToken.trim();
  if (!storedToken) {
    throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
  }
  const apiUrl = input.apiUrl.trim().replace(/\/+$/, "");
  if (!apiUrl) {
    throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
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
    throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
  }
  const accountId =
    isRecord(payload) && typeof payload._id === "string"
      ? payload._id.trim()
      : "";
  if (!accountId) {
    throw new EmailLinkError("AUTH_SERVICE_UNAVAILABLE", response.status);
  }
  const email =
    isRecord(payload) && typeof payload.email === "string"
      ? payload.email.trim()
      : "";
  return { accountId, email: email === "undefined" ? "" : email };
}
