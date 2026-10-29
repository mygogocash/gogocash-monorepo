import { isProfilePhoneLinkSupported } from "@mobile/auth/phoneLink";

/**
 * #4417 and #3670: step 1, "confirm it's you", before adding a sign-in method
 * or a first phone.
 *
 * The server asks for it only while ADD_SIGN_IN_STEP_UP_ENABLED=1 (a first
 * phone also while PHONE_ADD_STEP_UP_ENABLED=1): it refuses the add with
 * ADD_SIGN_IN_PROOF_REQUIRED or ADD_PHONE_PROOF_REQUIRED, or SUPPORT_REQUIRED
 * when no proof counts for the member. Only then does the app run step 1 and
 * send the same add again with `reauth_proof`. With both switches off the
 * server never asks, so the app sends exactly what it sent before.
 *
 * The proof is single-use and lasts 10 minutes. It goes to the one add that
 * asked for it and nowhere else: never stored, logged, put in a URL or sent
 * to analytics.
 */

/** The add routes a proof is issued for (ADD_SIGN_IN_PURPOSES in the API). */
export type AddSignInPurpose =
  | "email_password_link"
  | "line_link"
  | "minipay_link"
  | "phone_add"
  | "social_link"
  | "telegram_link";

/** The step-1 ways this build runs, as GET /auth/social-links names them. */
export type StepUpMethod =
  "email_code" | "facebook" | "password" | "phone_code";

/** What the add asked for; the sheet opens with it. */
export type StepUpProofRequest = {
  purpose: AddSignInPurpose;
  /** The last proof was refused (spent or expired): the sheet says so. */
  again: boolean;
  /** No proof counts for this member: the sheet shows the support path. */
  support: boolean;
};

/** Opens step 1; resolves with the proof, or null when the member closed it. */
export type RequestStepUpProof = (
  request: StepUpProofRequest,
) => Promise<string | null>;

export type StepUpErrorCode =
  | "ADD_PHONE_PROOF_REQUIRED"
  | "ADD_SIGN_IN_PROOF_REQUIRED"
  | "AUTH_SERVICE_UNAVAILABLE"
  | "CURRENT_EMAIL_MISMATCH"
  | "FRESH_EMAIL_CODE_REQUIRED"
  | "FRESH_SIGN_IN_REQUIRED"
  | "NO_CURRENT_EMAIL"
  | "PROOF_METHOD_NOT_AVAILABLE"
  | "PROOF_METHOD_REQUIRED"
  | "PROOF_PURPOSE_INVALID"
  | "SESSION_REAUTH_REQUIRED"
  | "SIGN_IN_MISMATCH"
  | "STEP_UP_FAILED"
  | "SUPPORT_REQUIRED"
  | "TERMS_REACCEPTANCE_REQUIRED"
  | "USE_EMAIL_CODE";

/** The codes POST /auth/reauth/add-sign-in answers with (auth-flow-error-codes.ts). */
const STEP_UP_SERVER_CODES: ReadonlySet<string> = new Set<StepUpErrorCode>([
  "CURRENT_EMAIL_MISMATCH",
  "FRESH_EMAIL_CODE_REQUIRED",
  "FRESH_SIGN_IN_REQUIRED",
  "NO_CURRENT_EMAIL",
  "PROOF_METHOD_NOT_AVAILABLE",
  "PROOF_METHOD_REQUIRED",
  "PROOF_PURPOSE_INVALID",
  "SIGN_IN_MISMATCH",
  "SUPPORT_REQUIRED",
  "USE_EMAIL_CODE",
]);

/** The ways in display order: the quickest first. */
const METHOD_ORDER: readonly StepUpMethod[] = [
  "password",
  "email_code",
  "facebook",
  "phone_code",
];

export class StepUpError extends Error {
  readonly code: StepUpErrorCode;
  readonly status: number | undefined;

  constructor(code: StepUpErrorCode, status?: number) {
    super(`Step 1 refused: ${code}`);
    this.name = "StepUpError";
    this.code = code;
    this.status = status;
  }
}

const CONFIRM_AGAIN =
  "Your last confirmation has expired. Confirm it's you again.";
const NOT_AVAILABLE =
  "This way can't confirm it's you right now. Choose another way.";
const TRY_AGAIN = "Something went wrong. Please try again.";
const LINK_BODY =
  "To keep your account safe, confirm it's you before you add a new way to sign in.";
const LINK_SUPPORT =
  "For your safety, our support team will confirm it's you before you add a new way to sign in.";

/** Screen copy per step-up code, in English; screens pass it through tc(). */
export const STEP_UP_ERROR_COPY: Record<StepUpErrorCode, string> = {
  ADD_PHONE_PROOF_REQUIRED: CONFIRM_AGAIN,
  ADD_SIGN_IN_PROOF_REQUIRED: CONFIRM_AGAIN,
  AUTH_SERVICE_UNAVAILABLE:
    "We couldn't finish that just now. Please try again.",
  CURRENT_EMAIL_MISMATCH:
    "That code was for a different email. Use the code we sent to the email on this account.",
  FRESH_EMAIL_CODE_REQUIRED:
    "That code has expired. Send a new code to your current email.",
  FRESH_SIGN_IN_REQUIRED:
    "That sign-in has expired. Please confirm it's you again.",
  NO_CURRENT_EMAIL: NOT_AVAILABLE,
  PROOF_METHOD_NOT_AVAILABLE: NOT_AVAILABLE,
  PROOF_METHOD_REQUIRED: TRY_AGAIN,
  PROOF_PURPOSE_INVALID: TRY_AGAIN,
  SESSION_REAUTH_REQUIRED:
    "Your session expired. Sign in again, then link your account.",
  SIGN_IN_MISMATCH:
    "That sign-in belongs to a different account. Use the one you sign in to GoGoCash with.",
  STEP_UP_FAILED: TRY_AGAIN,
  SUPPORT_REQUIRED: LINK_SUPPORT,
  TERMS_REACCEPTANCE_REQUIRED:
    "Review and accept the updated Terms of Service first, then try again.",
  USE_EMAIL_CODE: NOT_AVAILABLE,
};

/** The line under the title, per add route. */
export const STEP_UP_BODY_COPY: Record<AddSignInPurpose, string> = {
  email_password_link: LINK_BODY,
  line_link: LINK_BODY,
  minipay_link: LINK_BODY,
  phone_add:
    "To keep your account safe, confirm it's you before you add a phone number.",
  social_link: LINK_BODY,
  telegram_link: LINK_BODY,
};

/** The support path's words, per add route (SUPPORT_REQUIRED, the D19 fallback). */
export const STEP_UP_SUPPORT_COPY: Record<AddSignInPurpose, string> = {
  email_password_link: LINK_SUPPORT,
  line_link: LINK_SUPPORT,
  minipay_link: LINK_SUPPORT,
  phone_add:
    "For your safety, our support team will confirm it's you before you add a phone number.",
  social_link: LINK_SUPPORT,
  telegram_link: LINK_SUPPORT,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function codeOf(payload: unknown): string {
  return isRecord(payload) && typeof payload.code === "string"
    ? payload.code
    : "";
}

/**
 * An add route's refusal that asks for step 1 (STEP_UP_REQUIRED) or for
 * support (SUPPORT_REQUIRED), else null. Only a server with a switch on sends
 * these.
 */
export function readAddRouteStepUp(
  status: number,
  payload: unknown,
): "STEP_UP_REQUIRED" | "SUPPORT_REQUIRED" | null {
  if (status !== 400) return null;
  const code = codeOf(payload);
  if (
    code === "ADD_SIGN_IN_PROOF_REQUIRED" ||
    code === "ADD_PHONE_PROOF_REQUIRED"
  )
    return "STEP_UP_REQUIRED";
  return code === "SUPPORT_REQUIRED" ? "SUPPORT_REQUIRED" : null;
}

export type StepUpMethodSupportContext = {
  hasEmail: boolean;
  hasPhone: boolean;
  nativeFacebookConfigured: boolean;
  platform: string;
  purpose: AddSignInPurpose;
  restrictedInAppBrowser: boolean;
};

/** Whether this device can run `method` now. */
export function resolveStepUpMethodSupport(
  method: StepUpMethod,
  context: StepUpMethodSupportContext,
): boolean {
  switch (method) {
    case "password":
    case "email_code":
      return context.hasEmail;
    case "facebook":
      // The web pop-up cannot finish inside LINE's or Facebook's own browser.
      return context.platform === "web"
        ? !context.restrictedInAppBrowser
        : (context.platform === "android" || context.platform === "ios") &&
            context.nativeFacebookConfigured;
    case "phone_code":
      // A first phone never proves with a phone; the API lists this only for a phone sign-up.
      return (
        context.purpose !== "phone_add" &&
        context.hasPhone &&
        isProfilePhoneLinkSupported(context.platform)
      );
  }
}

type BaseArgs = {
  apiUrl: string;
  backendAccessToken: string;
  fetchImpl?: typeof fetch;
};

function stepUpError(status: number, payload: unknown): StepUpError {
  const code = codeOf(payload);
  // The Terms guard (428): the remedy is the Terms, not another try.
  if (status === 428 || code === "TERMS_REACCEPTANCE_REQUIRED") {
    return new StepUpError("TERMS_REACCEPTANCE_REQUIRED", status);
  }
  if (STEP_UP_SERVER_CODES.has(code)) {
    return new StepUpError(code as StepUpErrorCode, status);
  }
  if (status === 401 || status === 403) {
    return new StepUpError("SESSION_REAUTH_REQUIRED", status);
  }
  if (status === 429 || status >= 500) {
    return new StepUpError("AUTH_SERVICE_UNAVAILABLE", status);
  }
  return new StepUpError("STEP_UP_FAILED", status);
}

async function requestStepUp(
  args: BaseArgs & {
    body?: Record<string, string>;
    method: "GET" | "POST";
    path: string;
  },
): Promise<unknown> {
  const baseUrl = args.apiUrl.trim().replace(/\/+$/, "");
  if (!baseUrl) throw new StepUpError("AUTH_SERVICE_UNAVAILABLE");
  const token = args.backendAccessToken.trim();
  if (!token) throw new StepUpError("SESSION_REAUTH_REQUIRED");
  let response: Response;
  try {
    response = await (args.fetchImpl ?? fetch)(`${baseUrl}${args.path}`, {
      ...(args.body ? { body: JSON.stringify(args.body) } : {}),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(args.body ? { "Content-Type": "application/json" } : {}),
      },
      method: args.method,
    });
  } catch {
    throw new StepUpError("AUTH_SERVICE_UNAVAILABLE");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw stepUpError(response.status, payload);
  return payload;
}

/** GET /auth/social-links: the ways that count for this member now, in display order. */
export async function fetchStepUpMethods(
  args: BaseArgs,
): Promise<StepUpMethod[]> {
  const payload = await requestStepUp({
    ...args,
    method: "GET",
    path: "/auth/social-links",
  });
  const listed =
    isRecord(payload) && Array.isArray(payload.step_up_methods)
      ? new Set(
          payload.step_up_methods.filter(
            (entry): entry is string => typeof entry === "string",
          ),
        )
      : new Set<string>();
  return METHOD_ORDER.filter((method) => listed.has(method));
}

/**
 * POST /auth/reauth/add-sign-in with exactly one credential: `idToken`, a
 * Firebase sign-in made moments ago, or `tempToken`, POST
 * /auth/email/verify-otp's token for a code to the verified email.
 */
export async function proveForSignInAdd(
  args: BaseArgs & { purpose: AddSignInPurpose } & (
      { idToken: string } | { tempToken: string }
    ),
): Promise<{ reauthProof: string }> {
  const body: Record<string, string> =
    "idToken" in args
      ? { idToken: args.idToken, purpose: args.purpose }
      : { purpose: args.purpose, temp_token: args.tempToken };
  const payload = await requestStepUp({
    apiUrl: args.apiUrl,
    backendAccessToken: args.backendAccessToken,
    body,
    fetchImpl: args.fetchImpl,
    method: "POST",
    path: "/auth/reauth/add-sign-in",
  });
  const reauthProof =
    isRecord(payload) && typeof payload.reauth_proof === "string"
      ? payload.reauth_proof.trim()
      : "";
  if (!reauthProof) throw new StepUpError("AUTH_SERVICE_UNAVAILABLE");
  return { reauthProof };
}
