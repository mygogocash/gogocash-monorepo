import {
  type AddSignInPurpose,
  fetchStepUpMethods,
  proveForSignInAdd,
  requestMiniPayProofNonce,
  STEP_UP_ERROR_COPY,
  type StepUpCredential,
  type StepUpElsewhereMethod,
  StepUpError,
  type StepUpMethod,
} from "@mobile/auth/addSignInProof";
import {
  isOtpCodeError,
  sendErrorCopy,
  toSendErrorKind,
} from "@mobile/auth/authSendErrorKind";
import {
  emailAuthErrorCopy,
  toEmailAuthErrorKind,
} from "@mobile/auth/emailAuthErrorKind";
import {
  EMAIL_CHANGE_ERROR_COPY,
  EmailLinkError,
  requestEmailOtp,
  verifyEmailOtp,
} from "@mobile/auth/emailLink";
import type {
  ConfirmPhoneOtpOptions,
  PhoneOtpConfirmation,
} from "@mobile/auth/firebasePhoneAuth";
import { LineLoginRedirectStartedError } from "@mobile/auth/lineLogin";
import { LineProofStartError } from "@mobile/auth/lineProofFlow";
import { NativeLineNotConfiguredError } from "@mobile/auth/nativeLineAuth";
import { PHONE_CHANGE_ERROR_COPY } from "@mobile/auth/phoneLink";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import {
  mobileSessionMatchesIdentity,
  type MobileSessionIdentity,
  type MobileSessionStore,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import type { TelegramAuthPayload } from "@mobile/auth/telegramLogin";
import {
  socialLinkFailureCopy,
  toSocialLinkOutcome,
} from "@mobile/account/socialLinkOutcome";
import { requestLegalAcceptanceRecheck } from "@mobile/legal/legalAcceptanceRecheck";

import { type SendSms, toAccountPhoneE164 } from "./phoneChangeFlow";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";

/**
 * #4417 and #3670 step 1, "confirm it's you", for one add route. It runs only
 * after the server refused the add asking for it. One flow per opening of the
 * sheet: the email code token and the phone sign-in live in this flow's memory
 * only, and the proof is handed back once and kept nowhere. Nothing here logs,
 * stores or puts in a URL a proof, a token, a code, a password, an address or
 * a number. Before every request the flow re-reads the stored session and
 * stops if it is not the account it started for. Every sign-in is made now.
 */

export type StepUpMethods =
  | { kind: "methods"; methods: StepUpMethod[] }
  /** No way counts for this member: support confirms it is them. */
  | { kind: "support" }
  /**
   * Ways count, but none runs on this device. `elsewhere` (#3670 s3a) names
   * the member's way that runs on another surface, for the words.
   */
  | { kind: "notHere"; elsewhere?: StepUpElsewhereMethod }
  | { kind: "failed"; message: string };

export type StepUpOutcome =
  | { ok: true; proof?: string; redirecting?: boolean }
  | {
      ok: false;
      /** English catalogue copy; the sheet shows it through tc(). "" says nothing. */
      message: string;
      /** The member closed the provider's window. */
      cancelled?: boolean;
      /** No way counts: the sheet shows the support path. */
      support?: boolean;
      /** This way does not count now: back to the list, read again. */
      otherWay?: boolean;
      wrongPassword?: boolean;
      /** A code went out moments ago; another may be sent after this many seconds. */
      retryAfterSeconds?: number;
    };

type StepUpFailure = Extract<StepUpOutcome, { ok: false }>;

export type AddSignInStepUpFlow = {
  loadMethods(): Promise<StepUpMethods>;
  confirmWithPassword(password: string): Promise<StepUpOutcome>;
  sendEmailCode(): Promise<StepUpOutcome>;
  confirmWithEmailCode(code: string): Promise<StepUpOutcome>;
  confirmWithFacebook(): Promise<StepUpOutcome>;
  /** #3670 s3a: a Telegram confirmation made now, through the pop-up. */
  confirmWithTelegram(): Promise<StepUpOutcome>;
  /** #3670 s3a: a MiniPay signature over a fresh proof nonce. */
  confirmWithMiniPay(): Promise<StepUpOutcome>;
  /** #3670 s3b: a LINE login made now on the phone apps, by its ID token. */
  confirmWithLine(): Promise<StepUpOutcome>;
  sendPhoneCode(): Promise<StepUpOutcome>;
  confirmWithPhoneCode(code: string): Promise<StepUpOutcome>;
};

export type AddSignInStepUpFlowDeps = {
  accountDataSource: AccountDataSource;
  apiUrl: string;
  purpose: AddSignInPurpose;
  /** The account's email on this device ("" when none). */
  email: string;
  /** The account's phone on this device ("" when none). */
  phone: string;
  /** The account the flow started for. */
  owner: MobileSessionIdentity;
  getStore(): Promise<Pick<MobileSessionStore, "getSession"> | null>;
  isMethodSupported(method: StepUpMethod): boolean;
  /**
   * #3670 s3c-1b: true only in LINE's own in-app browser when web LINE would
   * otherwise be supported for this add and origin, so the sheet offers the
   * external-browser breakout instead of hiding LINE.
   */
  canOpenLineInExternalBrowser?: () => boolean;
  /** A Firebase password sign-in made now. */
  signInWithEmail(
    email: string,
    password: string,
  ): Promise<{ idToken: string }>;
  /** A Facebook sign-in made now: the pop-up on the web, the SDK on a phone. */
  signInWithFacebook(): Promise<{ idToken: string }>;
  /** #3670 s3a: a Telegram Login Widget confirmation made now (the web pop-up). */
  signInWithTelegram(): Promise<TelegramAuthPayload>;
  /** #3670 s3a: MiniPay signs a SIWE message over this proof nonce. */
  signWithMiniPay(
    nonce: string,
  ): Promise<{ message: string; signature: string }>;
  /**
   * #3670 s3b: a proof-only LINE login made now through the phone apps' LINE
   * SDK; `idToken` is "" when LINE sent none. Who is signed in never changes.
   */
  signInWithLine(): Promise<{ idToken: string }>;
  /**
   * #3670: logs out the session that LINE login left in LINE's SDK, once the
   * proof request has settled (in the provider queue). Best effort: it never
   * rejects.
   */
  releaseLine(): Promise<void>;
  sendSms: SendSms;
  /** Signs in to Firebase with the code just sent and returns that sign-in's ID token. */
  confirmSms(
    confirmation: PhoneOtpConfirmation,
    code: string,
    options: ConfirmPhoneOtpOptions,
  ): Promise<{ idToken: string }>;
  fetchImpl?: typeof fetch;
};

const OK: StepUpOutcome = { ok: true };
/** Every phone code signs in now (#2816), as in the change-phone flow. */
const FRESH: ConfirmPhoneOtpOptions = { freshSignIn: true };
/** These say "this way does not count now": the member picks another. */
const OTHER_WAY_CODES: ReadonlySet<string> = new Set([
  "NO_CURRENT_EMAIL",
  "PROOF_METHOD_NOT_AVAILABLE",
  "USE_EMAIL_CODE",
]);
/** Email-code refusals whose change-email words fit here too. */
const EMAIL_CODE_CODES: ReadonlySet<string> = new Set([
  "EMAIL_OTP_COOLDOWN",
  "EMAIL_OTP_EXPIRED",
  "EMAIL_OTP_INVALID",
  "EMAIL_VERIFICATION_REQUIRED",
]);
/**
 * #3670: LINE refusals a new LINE login cannot change: the server will not
 * take this login's token (FRESH_SIGN_IN_REQUIRED: not fresh, already used,
 * or for a channel the API does not allow, as when LINE_NATIVE_CHANNEL_ID is
 * unset), or LINE answered for another LINE account (SIGN_IN_MISMATCH).
 */
const LINE_DEAD_END_CODES: ReadonlySet<string> = new Set([
  "FRESH_SIGN_IN_REQUIRED",
  "SIGN_IN_MISMATCH",
]);

/** A step-1 refusal by its code, an email-code refusal by its code, else try again. */
function failure(error: unknown): StepUpFailure {
  if (error instanceof StepUpError) {
    if (error.code === "TERMS_REACCEPTANCE_REQUIRED") {
      requestLegalAcceptanceRecheck();
    }
    return {
      message: STEP_UP_ERROR_COPY[error.code],
      ok: false,
      ...(error.code === "SUPPORT_REQUIRED" ? { support: true } : {}),
      ...(OTHER_WAY_CODES.has(error.code) ? { otherWay: true } : {}),
    };
  }
  if (error instanceof EmailLinkError) {
    return {
      message: EMAIL_CODE_CODES.has(error.code)
        ? EMAIL_CHANGE_ERROR_COPY[error.code]
        : STEP_UP_ERROR_COPY.AUTH_SERVICE_UNAVAILABLE,
      ok: false,
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: error.retryAfterSeconds }),
    };
  }
  return { message: STEP_UP_ERROR_COPY.AUTH_SERVICE_UNAVAILABLE, ok: false };
}

/** Only a failure the server did not decide, or a lost session, keeps the phone sign-in. */
function keepsPhoneSignIn(error: unknown): boolean {
  return (
    !(error instanceof StepUpError) ||
    error.code === "AUTH_SERVICE_UNAVAILABLE" ||
    error.code === "SESSION_REAUTH_REQUIRED"
  );
}

export function createAddSignInStepUpFlow(
  deps: AddSignInStepUpFlowDeps,
): AddSignInStepUpFlow {
  const email = deps.email.trim().toLowerCase();
  const accountPhone = toAccountPhoneE164(deps.phone);
  const api = { apiUrl: deps.apiUrl, fetchImpl: deps.fetchImpl };
  let emailTempToken = "";
  let confirmation: PhoneOtpConfirmation | null = null;
  let phoneIdToken = "";
  // #3670: LINE is the only way the sheet shows now (set by loadMethods).
  let onlyLine = false;
  // #3670 s3c-1b: once web LINE starts leaving the page, a second call must
  // never restart beginLineProofConfirm (which clears the pending marker).
  let lineRedirecting = false;

  /**
   * #3670: where LINE is the member's only way, a LINE attempt that a new tap
   * cannot change ends on the support path, which these members had before
   * #4742. A member with another way keeps the words and the list.
   */
  function lineFailure(outcome: StepUpFailure): StepUpFailure {
    return onlyLine ? { ...outcome, support: true } : outcome;
  }

  /** The stored session's token, only while it is still the account this flow started for. */
  async function liveSession(): Promise<string> {
    const store = await deps.getStore();
    const session = store ? await store.getSession() : null;
    if (
      !store ||
      !session ||
      !mobileSessionMatchesIdentity(session, deps.owner) ||
      !hasUsableMobileSessionToken(session, deps.accountDataSource)
    ) {
      throw new StepUpError("SESSION_REAUTH_REQUIRED");
    }
    return String(session.access_token);
  }

  /** Trade one fresh credential for the proof of this flow's add route. */
  async function prove(credential: StepUpCredential): Promise<string> {
    const backendAccessToken = await liveSession();
    return (
      await proveForSignInAdd({
        ...api,
        backendAccessToken,
        purpose: deps.purpose,
        ...credential,
      })
    ).reauthProof;
  }

  return {
    async loadMethods() {
      onlyLine = false;
      try {
        const backendAccessToken = await liveSession();
        const listed = (
          await fetchStepUpMethods({ ...api, backendAccessToken })
        ).filter(
          (method) =>
            // A first phone never proves with a phone (the API does not list it there either).
            (deps.purpose !== "phone_add" || method !== "phone_code") &&
            // #3670 s3b/s3c-1b: LINE stays listed when it runs here, or when
            // LINE's own in-app browser can break out to Safari/Chrome. Where
            // it cannot run (an alias host, unset proof id, no webLine opt-in,
            // disallowed purpose, or a phone build without LINE's SDK) it
            // counts as no way so a LINE-only member keeps the support path.
            (method !== "line" ||
              deps.isMethodSupported("line") ||
              deps.canOpenLineInExternalBrowser?.() === true),
        );
        if (listed.length === 0) return { kind: "support" };
        const here = listed.filter((method) => deps.isMethodSupported(method));
        onlyLine = here.length === 1 && here[0] === "line";
        if (here.length > 0) return { kind: "methods", methods: here };
        // #3670 s3a/s3c-1b: a member's way that runs on another surface says where.
        const elsewhere = listed.find(
          (method): method is StepUpElsewhereMethod =>
            method === "minipay" || method === "telegram" || method === "line",
        );
        return elsewhere ? { elsewhere, kind: "notHere" } : { kind: "notHere" };
      } catch (error) {
        return { kind: "failed", message: failure(error).message };
      }
    },

    async confirmWithPassword(password) {
      try {
        await liveSession();
        const { idToken } = await deps.signInWithEmail(email, password);
        return { ok: true, proof: await prove({ idToken }) };
      } catch (error) {
        if (error instanceof StepUpError || error instanceof EmailLinkError) {
          return failure(error);
        }
        const kind = toEmailAuthErrorKind(error);
        if (kind === "invalid-credentials") {
          return {
            message: COPY.wrongPassword,
            ok: false,
            wrongPassword: true,
          };
        }
        if (kind === "rate-limit") {
          return { message: emailAuthErrorCopy["rate-limit"], ok: false };
        }
        return failure(error);
      }
    },

    async sendEmailCode() {
      try {
        await liveSession();
        await requestEmailOtp({ ...api, email });
        // A new code means a new token: the kept one belongs to the code before.
        emailTempToken = "";
        return OK;
      } catch (error) {
        const outcome = failure(error);
        // A cooldown means a code is already on its way.
        if (outcome.retryAfterSeconds !== undefined) emailTempToken = "";
        return outcome;
      }
    },

    async confirmWithEmailCode(code) {
      try {
        await liveSession();
        // The code is spent once it verifies and its token lasts five minutes:
        // a proof refused after that is tried again with the same token.
        if (!emailTempToken) {
          emailTempToken = (await verifyEmailOtp({ ...api, email, otp: code }))
            .tempToken;
        }
        const proof = await prove({ tempToken: emailTempToken });
        emailTempToken = "";
        return { ok: true, proof };
      } catch (error) {
        // The server no longer takes this token: the next try needs a new code.
        if (
          error instanceof StepUpError &&
          error.code === "FRESH_EMAIL_CODE_REQUIRED"
        ) {
          emailTempToken = "";
        }
        return failure(error);
      }
    },

    async confirmWithFacebook() {
      try {
        await liveSession();
        const { idToken } = await deps.signInWithFacebook();
        return { ok: true, proof: await prove({ idToken }) };
      } catch (error) {
        if (error instanceof StepUpError) return failure(error);
        const outcome = toSocialLinkOutcome(error);
        if (outcome.status === "cancelled") {
          return { cancelled: true, message: "", ok: false };
        }
        if (outcome.status === "failed" && outcome.code !== "LINK_FAILED") {
          return { message: socialLinkFailureCopy[outcome.code], ok: false };
        }
        return failure(error);
      }
    },

    async confirmWithTelegram() {
      try {
        // The account first: Telegram's pop-up never opens for another one.
        await liveSession();
        const telegram = await deps.signInWithTelegram();
        // Signed for 60 seconds and burned on use: traded at once, kept nowhere.
        return { ok: true, proof: await prove({ telegram }) };
      } catch (error) {
        if (error instanceof StepUpError) return failure(error);
        const outcome = toSocialLinkOutcome(error);
        if (outcome.status === "cancelled") {
          return { cancelled: true, message: "", ok: false };
        }
        if (outcome.status === "failed" && outcome.code !== "LINK_FAILED") {
          return { message: socialLinkFailureCopy[outcome.code], ok: false };
        }
        return failure(error);
      }
    },

    async confirmWithMiniPay() {
      try {
        const backendAccessToken = await liveSession();
        const nonce = await requestMiniPayProofNonce({
          ...api,
          backendAccessToken,
          purpose: deps.purpose,
        });
        const miniPay = await deps.signWithMiniPay(nonce);
        return { ok: true, proof: await prove({ miniPay }) };
      } catch (error) {
        if (error instanceof StepUpError) return failure(error);
        // EIP-1193 4001: the member declined in MiniPay; nothing was signed.
        if ((error as { code?: unknown } | null)?.code === 4001) {
          return { cancelled: true, message: "", ok: false };
        }
        return failure(error);
      }
    },

    async confirmWithLine() {
      if (lineRedirecting) {
        return { ok: true, redirecting: true };
      }
      try {
        // The account first: LINE's login never opens for another one.
        await liveSession();
        try {
          const { idToken } = await deps.signInWithLine();
          // LINE signed in but sent no ID token (`openid` not granted): this
          // way cannot confirm it, and nothing is sent.
          if (!idToken) {
            return lineFailure({
              message: STEP_UP_ERROR_COPY.PROOF_METHOD_NOT_AVAILABLE,
              ok: false,
            });
          }
          // Fresh for five minutes from LINE's `iat` and burned on use: traded
          // at once, kept nowhere.
          return { ok: true, proof: await prove({ lineIdToken: idToken }) };
        } finally {
          // #3670: the session this login left in LINE's SDK is logged out
          // once the proof request has settled, in the provider queue. Best
          // effort: it never rejects, and the sheet does not wait for it.
          void deps.releaseLine();
        }
      } catch (error) {
        // #3670 s3c-1b: on the web, `beginLineProofConfirm` leaves the page for
        // LINE via `LineLoginRedirectStartedError`. This is not an error.
        if (error instanceof LineLoginRedirectStartedError) {
          lineRedirecting = true;
          return { ok: true, redirecting: true };
        }
        if (error instanceof LineProofStartError) {
          const message =
            error.reason === "not-configured" || error.reason === "purpose"
              ? STEP_UP_ERROR_COPY.PROOF_METHOD_NOT_AVAILABLE
              : STEP_UP_ERROR_COPY.AUTH_SERVICE_UNAVAILABLE;
          return lineFailure({ message, ok: false });
        }
        if (error instanceof StepUpError) {
          const outcome = failure(error);
          return LINE_DEAD_END_CODES.has(error.code)
            ? lineFailure(outcome)
            : outcome;
        }
        // The member closed LINE's login (`auth/user-cancelled`).
        if (toSocialLinkOutcome(error).status === "cancelled") {
          return { cancelled: true, message: "", ok: false };
        }
        // This build cannot run LINE's SDK after all.
        if (error instanceof NativeLineNotConfiguredError) {
          return lineFailure(failure(error));
        }
        return failure(error);
      }
    },

    async sendPhoneCode() {
      if (!accountPhone) {
        return {
          message: STEP_UP_ERROR_COPY.PROOF_METHOD_NOT_AVAILABLE,
          ok: false,
          otherWay: true,
        };
      }
      try {
        await liveSession();
        confirmation = await deps.sendSms(accountPhone);
        phoneIdToken = "";
        return OK;
      } catch (error) {
        if (error instanceof StepUpError) return failure(error);
        return { message: sendErrorCopy[toSendErrorKind(error)], ok: false };
      }
    },

    async confirmWithPhoneCode(code) {
      try {
        await liveSession();
        if (!phoneIdToken) {
          if (!confirmation) {
            return {
              message: PHONE_CHANGE_ERROR_COPY.PHONE_VERIFICATION_REQUIRED,
              ok: false,
            };
          }
          phoneIdToken = (await deps.confirmSms(confirmation, code, FRESH))
            .idToken;
          confirmation = null;
        }
        const proof = await prove({ idToken: phoneIdToken });
        phoneIdToken = "";
        return { ok: true, proof };
      } catch (error) {
        if (!keepsPhoneSignIn(error)) phoneIdToken = "";
        if (error instanceof StepUpError) return failure(error);
        if (isOtpCodeError(error)) {
          return {
            message: PHONE_CHANGE_ERROR_COPY.PHONE_VERIFICATION_REQUIRED,
            ok: false,
          };
        }
        return failure(error);
      }
    },
  };
}
