import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { isLineWebProofPurpose } from "@mobile/auth/lineWebProof";
import { isProfilePhoneLinkSupported } from "@mobile/auth/phoneLink";
import type { TelegramAuthPayload } from "@mobile/auth/telegramLogin";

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

/**
 * The routes a proof is issued for (ADD_SIGN_IN_PURPOSES in the API): the add
 * routes, and (#4661) a manual MiniPay withdrawal to a wallet other than the
 * account's MiniPay sign-in wallet.
 */
export type AddSignInPurpose =
  | "email_password_link"
  | "line_link"
  | "minipay_link"
  | "payout_wallet"
  | "phone_add"
  | "social_link"
  | "telegram_link";

/** The step-1 ways this build runs, as GET /auth/social-links names them. */
export type StepUpMethod =
  | "email_code"
  | "facebook"
  | "line"
  | "minipay"
  | "password"
  | "phone_code"
  | "telegram";

/**
 * #3670 s3a/s3c-1b: the ways that can run on another surface than this one:
 * Telegram's pop-up in a web browser, MiniPay's wallet inside MiniPay, or
 * web LINE confirmation opened outside LINE's own in-app browser until s3c-2.
 */
export type StepUpElsewhereMethod = Extract<
  StepUpMethod,
  "line" | "minipay" | "telegram"
>;

/** #3670 s3c-1b: caller opt-in for web "confirm it's you with LINE". */
export type WebLineProofRequest = {
  /** Identifies this specific add so a held proof is never given to another add. */
  addId: string;
  /** Safe in-app path the proof callback returns to after holding the proof. */
  returnPath: string;
};

/** What the add asked for; the sheet opens with it. */
export type StepUpProofRequest = {
  purpose: AddSignInPurpose;
  /** The last proof was refused (spent or expired): the sheet says so. */
  again: boolean;
  /** No proof counts for this member: the sheet shows the support path. */
  support: boolean;
  /** #3670 s3c-1b: enables web LINE confirmation when present; omitted hides web LINE. */
  webLine?: WebLineProofRequest;
};

/** Opens step 1; resolves with the proof, or null when the member closed it. */
export type RequestStepUpProof = (
  request: StepUpProofRequest,
) => Promise<string | null>;

/**
 * #4417 s3d: after step 1, when a Telegram link's first Telegram confirmation
 * has grown too old to send again, asks the member to sign in to Telegram once
 * more. Telegram's pop-up opens from their tap. Resolves with that new
 * confirmation, or null when they close the step.
 */
export type RequestTelegramAgain = () => Promise<TelegramAuthPayload | null>;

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
  // #3670 s3a: the account's main Telegram login or main MiniPay wallet.
  "telegram",
  "minipay",
  // #3670 s3b: the account's main LINE login, on the phone apps.
  "line",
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
  payout_wallet:
    "To keep your account safe, confirm it's you before you withdraw to a different wallet.",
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
  payout_wallet:
    "For your safety, our support team will confirm it's you before you withdraw to a different wallet.",
  phone_add:
    "For your safety, our support team will confirm it's you before you add a phone number.",
  social_link: LINK_SUPPORT,
  telegram_link: LINK_SUPPORT,
};

/**
 * #3670 s3a: where a member's own way runs when it cannot run here (the "not
 * here" words). Telegram's pop-up needs a web browser outside Telegram's Mini
 * App and in-app browsers; MiniPay's wallet signs only inside MiniPay.
 */
export const STEP_UP_ELSEWHERE_COPY: Record<StepUpElsewhereMethod, string> = {
  line: "Open GoGoCash in Safari or Chrome to confirm with LINE.",
  minipay: "To confirm it's you with MiniPay, open GoGoCash in MiniPay.",
  telegram:
    "To confirm it's you with Telegram, open GoGoCash in your web browser.",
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
  /** #3670 s3a: this page runs inside MiniPay (its injected wallet). */
  miniPayRuntime: boolean;
  nativeFacebookConfigured: boolean;
  /** #3670 s3b: this build runs the native LINE login (nativeLineAuth). */
  nativeLineConfigured: boolean;
  platform: string;
  purpose: AddSignInPurpose;
  restrictedInAppBrowser: boolean;
  /** #3670 s3a: this build knows the Telegram bot's numeric id. */
  telegramLoginConfigured: boolean;
  /** #3670 s3a: this page runs inside Telegram's Mini App view. */
  telegramMiniApp: boolean;
  /** #3670 s3c-1b: EXPO_PUBLIC_LIFF_PROOF_ID is set. */
  webLineProofConfigured?: boolean;
  /** #3670 s3c-1b: current page origin equals the origin LINE returns to. */
  webLineOriginMatches?: boolean;
  /** #3670 s3c-1b: caller passed webLine ({ addId, returnPath }) for this add. */
  webLineRequestAllowed?: boolean;
};

/**
 * #3670 s3c-1b: true when web LINE confirmation is blocked only because the
 * member is inside LINE's own in-app browser (until s3c-2). Those members get
 * the "open in Safari or Chrome" breakout rather than hiding LINE completely.
 */
export function isWebLineExternalBrowserBreakout(
  context: StepUpMethodSupportContext & { lineInAppBrowser?: boolean },
): boolean {
  return (
    context.platform === "web" &&
    context.lineInAppBrowser === true &&
    context.webLineProofConfigured === true &&
    context.webLineOriginMatches === true &&
    context.webLineRequestAllowed === true &&
    isLineWebProofPurpose(context.purpose)
  );
}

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
    case "telegram":
      // #3670 s3a: the Login Widget pop-up runs on the web only, and its result
      // cannot come back inside Telegram's Mini App view or an in-app browser.
      return (
        context.platform === "web" &&
        context.telegramLoginConfigured &&
        !context.telegramMiniApp &&
        !context.restrictedInAppBrowser
      );
    case "minipay":
      // #3670 s3a: only MiniPay's own browser holds the wallet that signs.
      return context.platform === "web" && context.miniPayRuntime;
    case "line":
      if (context.platform === "android" || context.platform === "ios") {
        // #3670 s3b: a proof-only LINE login through the LINE SDK in the phone apps.
        return context.nativeLineConfigured;
      }
      // #3670 s3c-1b: web LINE redirect through the dedicated proof LIFF app,
      // only for allowed purposes on the canonical return origin outside
      // restricted in-app browsers when the caller explicitly opted in.
      return (
        context.platform === "web" &&
        context.webLineProofConfigured === true &&
        context.webLineOriginMatches === true &&
        context.webLineRequestAllowed === true &&
        isLineWebProofPurpose(context.purpose) &&
        !context.restrictedInAppBrowser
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
    body?: Record<string, unknown>;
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
  reportMaintenancePauseFromResponse(response);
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
 * The one credential step 1 trades for a proof: `idToken`, a Firebase sign-in
 * made moments ago; `tempToken`, POST /auth/email/verify-otp's token for a code
 * to the verified email; `telegram` (#3670 s3a), the Login Widget result of a
 * Telegram confirmation made now, exactly as Telegram gave it; `miniPay`
 * (#3670 s3a), a SIWE message and its signature by the MiniPay wallet over a
 * nonce from {@link requestMiniPayProofNonce}; or `lineIdToken` (#3670 s3b),
 * the ID token of a LINE login made now in the phone apps.
 */
export type StepUpCredential =
  | { idToken: string }
  | { tempToken: string }
  | { telegram: TelegramAuthPayload }
  | { miniPay: { message: string; signature: string } }
  | { lineIdToken: string };

/** POST /auth/reauth/add-sign-in with one credential for this add's purpose. */
export async function proveForSignInAdd(
  args: BaseArgs & { purpose: AddSignInPurpose } & StepUpCredential,
): Promise<{ reauthProof: string }> {
  const body: Record<string, unknown> = { purpose: args.purpose };
  if ("idToken" in args) {
    body.idToken = args.idToken;
  } else if ("tempToken" in args) {
    body.temp_token = args.tempToken;
  } else if ("telegram" in args) {
    // Every field is in Telegram's signature: sent unchanged, nothing added.
    body.telegram = args.telegram;
  } else if ("lineIdToken" in args) {
    // #3670 s3b: the raw ID token; the server has LINE check it, then burns it.
    body.line_id_token = args.lineIdToken;
  } else {
    // The server takes the wallet from the account: these two fields only.
    body.minipay = {
      message: args.miniPay.message,
      signature: args.miniPay.signature,
    };
  }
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

/** The nonce form the server's SIWE check takes (apps/api/src/auth/minipay-siwe-message.ts). */
const PROOF_NONCE = /^[A-Za-z0-9]{8,64}$/;

/**
 * #3670 s3a: POST /auth/reauth/minipay-nonce, the first half of the MiniPay
 * way. The server binds the nonce to this member, the account's main MiniPay
 * wallet and this add's purpose; it lasts five minutes and only step 1 spends
 * it. It is checked against the server's own form before it goes into the
 * message the member signs, so no line break can reach that message. Never
 * stored or logged.
 */
export async function requestMiniPayProofNonce(
  args: BaseArgs & { purpose: AddSignInPurpose },
): Promise<string> {
  const payload = await requestStepUp({
    apiUrl: args.apiUrl,
    backendAccessToken: args.backendAccessToken,
    body: { purpose: args.purpose },
    fetchImpl: args.fetchImpl,
    method: "POST",
    path: "/auth/reauth/minipay-nonce",
  });
  const nonce =
    isRecord(payload) && typeof payload.nonce === "string"
      ? payload.nonce.trim()
      : "";
  if (!PROOF_NONCE.test(nonce)) {
    throw new StepUpError("AUTH_SERVICE_UNAVAILABLE");
  }
  return nonce;
}
