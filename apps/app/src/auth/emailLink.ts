export type EmailLinkErrorCode =
  | "AUTH_SERVICE_UNAVAILABLE"
  | "EMAIL_ALREADY_LINKED"
  | "EMAIL_LINK_FAILED"
  | "EMAIL_OTP_COOLDOWN"
  | "EMAIL_OTP_EXPIRED"
  | "EMAIL_OTP_INVALID"
  | "EMAIL_VERIFICATION_REQUIRED"
  | "SESSION_REAUTH_REQUIRED";

const EMAIL_LINK_ERROR_MESSAGES: Record<EmailLinkErrorCode, string> = {
  AUTH_SERVICE_UNAVAILABLE: "Email verification service is unavailable.",
  EMAIL_ALREADY_LINKED:
    "This email is already linked to another account. Sign in with that account or use a different email.",
  EMAIL_LINK_FAILED: "The verified email could not be linked.",
  EMAIL_OTP_COOLDOWN:
    "A code was just sent. Wait a moment before asking for another one.",
  EMAIL_OTP_EXPIRED: "That code has expired. Send a new one.",
  EMAIL_OTP_INVALID: "That code is wrong. Check the digits and try again.",
  EMAIL_VERIFICATION_REQUIRED:
    "Verify this email with a new code before creating the password.",
  SESSION_REAUTH_REQUIRED:
    "Your sign-in session is required to link this email.",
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
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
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
  fetchImpl?: typeof fetch;
}): Promise<{ email?: string }> {
  const storedToken = input.backendAccessToken.trim();
  if (!storedToken) {
    throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
  }
  const response = await (input.fetchImpl ?? fetch)(
    `${input.apiUrl.replace(/\/+$/, "")}/auth/link/email-password`,
    {
      body: JSON.stringify({
        idToken: input.firebaseIdToken,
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
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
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
