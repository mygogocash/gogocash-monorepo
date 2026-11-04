import {
  changeEmail,
  EMAIL_CHANGE_ERROR_COPY,
  EmailLinkError,
  type EmailLinkErrorCode,
  proveCurrentEmail,
  provePasswordForEmailChange,
  readAccountEmail,
  requestEmailOtp,
  verifyEmailOtp,
} from "@mobile/auth/emailLink";
import {
  emailAuthErrorCopy,
  toEmailAuthErrorKind,
} from "@mobile/auth/emailAuthErrorKind";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import {
  mobileSessionMatchesIdentity,
  type MobileSessionIdentity,
  type MobileSessionStore,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { requestLegalAcceptanceRecheck } from "@mobile/legal/legalAcceptanceRecheck";

import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";

/**
 * #3664 change email, the owner-approved three steps (design canvas v200,
 * look B): 1 confirm it's you (the account's password, or a code to the
 * current email), 2 the new email, 3 the code to the new email. The new
 * address keeps the same password: a member who confirmed with the password
 * sends it again for the new address's Firebase login without typing it twice.
 *
 * The step-1 proof and the password live only in this flow's memory, for one
 * opening of the sheet. Nothing here logs or puts in a URL a proof, a token, a
 * code, a password or an address, and the only thing it stores is the session:
 * the new email and (#4430) the fresh pair the change answers with. Before
 * every request the flow
 * re-reads the stored session and stops if it is not the account it started
 * for. Every Firebase sign-in is made now; no cached Firebase token is used.
 */

export type EmailChangeStep = "confirm" | "newEmail" | "newCode";

export type EmailChangeOutcome =
  | { ok: true }
  | {
      ok: false;
      /** English catalogue copy; the sheet shows it through tc(). */
      message: string;
      /** The step the member goes back to, or null to stay on this one. */
      backTo: EmailChangeStep | null;
      /** Step 3 shows the password box: the new address needs a password login. */
      needsPassword?: boolean;
      /** The password box turns red. */
      wrongPassword?: boolean;
      /** A code went out moments ago; another may be sent after this many seconds. */
      retryAfterSeconds?: number;
      /**
       * The device's email was out of date and is now the account's (#3664): the
       * session took it, the proof and password are gone, and the sheet says so
       * once and closes.
       */
      refreshed?: boolean;
    };

export type EmailChangeFlow = {
  sendCurrentCode(): Promise<EmailChangeOutcome>;
  confirmWithCode(code: string): Promise<EmailChangeOutcome>;
  confirmWithPassword(password: string): Promise<EmailChangeOutcome>;
  sendNewCode(newEmail: string): Promise<EmailChangeOutcome>;
  /** `password` is what the member typed on step 3, or "" when no box was shown. */
  finish(code: string, password: string): Promise<EmailChangeOutcome>;
  /** True after step 1 used the password: step 3 sends it again without asking. */
  hasPassword(): boolean;
};

type SessionStore = Pick<
  MobileSessionStore,
  "getSession" | "updateSessionIfAccessTokenMatches"
>;

export type EmailChangeFlowDeps = {
  accountDataSource: AccountDataSource;
  apiUrl: string;
  /** The verified email on this device. */
  currentEmail: string;
  /** The account the flow started for. */
  owner: MobileSessionIdentity;
  getStore(): Promise<SessionStore | null>;
  /** A Firebase password sign-in made now. */
  signInWithEmail(
    email: string,
    password: string,
  ): Promise<{ idToken: string }>;
  /** A Firebase password login created now. */
  registerWithEmail(
    email: string,
    password: string,
  ): Promise<{ idToken: string }>;
  fetchImpl?: typeof fetch;
};

const OK: EmailChangeOutcome = { ok: true };
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Refusals that may mean the device's email is out of date (#3664). */
const STALE_EMAIL_CODES: ReadonlySet<EmailLinkErrorCode> =
  new Set<EmailLinkErrorCode>([
    "CURRENT_EMAIL_MISMATCH",
    "CURRENT_PASSWORD_MISMATCH",
    "NO_CURRENT_EMAIL",
  ]);

/** The outcome once the device's email has been replaced by the account's. */
const EMAIL_REFRESHED: EmailChangeOutcome = {
  backTo: null,
  message: COPY.emailChangeRefreshed,
  ok: false,
  refreshed: true,
};

/** A server refusal by its code: its words, and the step it sends the member back to. */
function refusal(
  code: EmailLinkErrorCode,
  retryAfterSeconds?: number,
): EmailChangeOutcome {
  // A stale Terms version: the Terms gate checks again now and shows the Terms.
  if (code === "TERMS_REACCEPTANCE_REQUIRED") requestLegalAcceptanceRecheck();
  const backTo: EmailChangeStep | null =
    code === "CURRENT_EMAIL_MISMATCH" || code === "CURRENT_EMAIL_PROOF_REQUIRED"
      ? "confirm"
      : code === "EMAIL_ALREADY_LINKED" || code === "EMAIL_UNCHANGED"
        ? "newEmail"
        : null;
  return {
    backTo,
    message: EMAIL_CHANGE_ERROR_COPY[code],
    ok: false,
    ...(code === "NEW_EMAIL_PASSWORD_REQUIRED" ? { needsPassword: true } : {}),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  };
}

/** Anything thrown: a server refusal by its code, a Firebase password failure by its kind, else try again. */
function failure(error: unknown, step: EmailChangeStep): EmailChangeOutcome {
  if (error instanceof EmailLinkError) {
    return refusal(error.code, error.retryAfterSeconds);
  }
  const kind = toEmailAuthErrorKind(error);
  if (kind === "invalid-credentials" && step === "newCode") {
    return {
      backTo: null,
      message: COPY.emailChangeOtherPassword,
      needsPassword: true,
      ok: false,
      wrongPassword: true,
    };
  }
  if (kind === "invalid-credentials") {
    return {
      backTo: null,
      message: COPY.wrongPassword,
      ok: false,
      wrongPassword: true,
    };
  }
  if (kind === "weak-password") {
    return {
      backTo: null,
      message: emailAuthErrorCopy["weak-password"],
      needsPassword: true,
      ok: false,
      wrongPassword: true,
    };
  }
  if (kind === "rate-limit") {
    return {
      backTo: null,
      message: emailAuthErrorCopy["rate-limit"],
      ok: false,
    };
  }
  return {
    backTo: null,
    message: EMAIL_CHANGE_ERROR_COPY.AUTH_SERVICE_UNAVAILABLE,
    ok: false,
  };
}

export function createEmailChangeFlow(
  deps: EmailChangeFlowDeps,
): EmailChangeFlow {
  const currentEmail = deps.currentEmail.trim().toLowerCase();
  const api = { apiUrl: deps.apiUrl, fetchImpl: deps.fetchImpl };
  let proof = "";
  let password = "";
  let newEmail = "";
  let currentTempToken = "";
  let newTempToken = "";

  /** The stored session, only while it is still the account this flow started for. */
  async function liveSession(): Promise<{
    accessToken: string;
    store: SessionStore;
  }> {
    const store = await deps.getStore();
    const session = store ? await store.getSession() : null;
    if (
      !store ||
      !session ||
      !mobileSessionMatchesIdentity(session, deps.owner) ||
      !hasUsableMobileSessionToken(session, deps.accountDataSource)
    ) {
      throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
    }
    return { accessToken: String(session.access_token), store };
  }

  /**
   * #3664: a refusal that the device's email is out of date. The account's
   * email is read with the stored session; when it differs, the session takes
   * it and the flow says so. Anything else (a failed read, another account, the
   * same email, a session that cannot take it) is today's refusal: null.
   */
  async function refreshedIfStale(
    error: unknown,
  ): Promise<EmailChangeOutcome | null> {
    if (!(error instanceof EmailLinkError) || !STALE_EMAIL_CODES.has(error.code))
      return null;
    try {
      const { accessToken, store } = await liveSession();
      const account = await readAccountEmail({
        ...api,
        backendAccessToken: accessToken,
      });
      if (deps.owner.accountId && account.accountId !== deps.owner.accountId)
        return null;
      if (account.email.toLowerCase() === currentEmail) return null;
      const written = await store.updateSessionIfAccessTokenMatches?.(
        accessToken,
        { email: account.email || null },
      );
      if (written !== true) return null;
    } catch {
      return null;
    }
    proof = "";
    password = "";
    currentTempToken = "";
    newTempToken = "";
    return EMAIL_REFRESHED;
  }

  /** The new address's Firebase password login: created now, or signed in to when it exists. */
  async function passwordLoginFor(
    email: string,
    typed: string,
  ): Promise<string> {
    try {
      return (await deps.registerWithEmail(email, typed)).idToken;
    } catch (error) {
      if (toEmailAuthErrorKind(error) !== "email-in-use") throw error;
      return (await deps.signInWithEmail(email, typed)).idToken;
    }
  }

  return {
    hasPassword: () => password !== "",

    async sendCurrentCode() {
      try {
        await liveSession();
        await requestEmailOtp({ ...api, email: currentEmail });
        // A new code means a new token: the kept one belongs to the code before.
        currentTempToken = "";
        return OK;
      } catch (error) {
        const outcome = failure(error, "confirm");
        // A cooldown means a code is already on its way, as with the new address.
        if (!outcome.ok && outcome.retryAfterSeconds !== undefined) {
          currentTempToken = "";
        }
        return outcome;
      }
    },

    async confirmWithCode(code) {
      try {
        await liveSession();
        // The code is spent once it verifies, and the token lasts five minutes:
        // a proof refused after that is tried again with the same token.
        if (!currentTempToken) {
          currentTempToken = (
            await verifyEmailOtp({ ...api, email: currentEmail, otp: code })
          ).tempToken;
        }
        const { accessToken } = await liveSession();
        const issued = await proveCurrentEmail({
          ...api,
          backendAccessToken: accessToken,
          tempToken: currentTempToken,
        });
        proof = issued.reauthProof;
        password = "";
        currentTempToken = "";
        return OK;
      } catch (error) {
        // The server no longer accepts this token: the next try needs a new code.
        if (
          error instanceof EmailLinkError &&
          error.code === "FRESH_EMAIL_CODE_REQUIRED"
        ) {
          currentTempToken = "";
        }
        return (await refreshedIfStale(error)) ?? failure(error, "confirm");
      }
    },

    async confirmWithPassword(typed) {
      try {
        await liveSession();
        const { idToken } = await deps.signInWithEmail(currentEmail, typed);
        const { accessToken } = await liveSession();
        const issued = await provePasswordForEmailChange({
          ...api,
          backendAccessToken: accessToken,
          firebaseIdToken: idToken,
        });
        proof = issued.reauthProof;
        password = typed;
        return OK;
      } catch (error) {
        return (await refreshedIfStale(error)) ?? failure(error, "confirm");
      }
    },

    async sendNewCode(typed) {
      const next = typed.trim().toLowerCase();
      if (!EMAIL_SHAPE.test(next)) {
        return { backTo: null, message: COPY.emailChangeInvalid, ok: false };
      }
      if (next === currentEmail) return refusal("EMAIL_UNCHANGED");
      try {
        await liveSession();
        await requestEmailOtp({ ...api, email: next });
      } catch (error) {
        const outcome = failure(error, "newEmail");
        // A cooldown means a code to this address is already on its way.
        if (!outcome.ok && outcome.retryAfterSeconds !== undefined) {
          newEmail = next;
          newTempToken = "";
        }
        return outcome;
      }
      newEmail = next;
      newTempToken = "";
      return OK;
    },

    async finish(code, typedPassword) {
      if (!proof) return refusal("CURRENT_EMAIL_PROOF_REQUIRED");
      if (!newEmail) {
        return {
          backTo: "newEmail",
          message: EMAIL_CHANGE_ERROR_COPY.NEW_EMAIL_CODE_REQUIRED,
          ok: false,
        };
      }
      try {
        await liveSession();
        // The new address's code token lasts five minutes and is not single use,
        // so a refused change is sent again without a new code.
        if (!newTempToken) {
          newTempToken = (
            await verifyEmailOtp({ ...api, email: newEmail, otp: code })
          ).tempToken;
        }
      } catch (error) {
        return failure(error, "newCode");
      }
      const passwordForNew = password || typedPassword;
      let firebaseIdToken = "";
      if (passwordForNew) {
        try {
          await liveSession();
          firebaseIdToken = await passwordLoginFor(newEmail, passwordForNew);
        } catch (error) {
          const kind = toEmailAuthErrorKind(error);
          // Firebase turned this password down for the new address: step 3 asks for one.
          if (kind === "invalid-credentials" || kind === "weak-password")
            password = "";
          return failure(error, "newCode");
        }
      }
      try {
        const { accessToken, store } = await liveSession();
        const changed = await changeEmail({
          ...api,
          backendAccessToken: accessToken,
          reauthProof: proof,
          tempToken: newTempToken,
          ...(firebaseIdToken ? { firebaseIdToken } : {}),
        });
        const email = changed.email ?? newEmail;
        proof = "";
        password = "";
        newTempToken = "";
        try {
          // #4430 item 2: the server ended every other session; the fresh pair
          // keeps this device signed in. Written only while the stored session
          // is still the one that made the change, so a session that changed
          // meanwhile is never overwritten (that device signs in again).
          await store.updateSessionIfAccessTokenMatches?.(accessToken, {
            email,
            ...(firebaseIdToken ? { has_email_password: true } : {}),
            ...(changed.session
              ? {
                  access_token: changed.session.accessToken,
                  refresh_token: changed.session.refreshToken,
                }
              : {}),
          });
        } catch {
          // The change landed on the server; the page catches up on the next profile read.
        }
        return OK;
      } catch (error) {
        if (
          error instanceof EmailLinkError &&
          error.code === "CURRENT_EMAIL_PROOF_REQUIRED"
        ) {
          // A spent or expired proof cannot be used again: back to step 1.
          proof = "";
          password = "";
        }
        if (
          error instanceof EmailLinkError &&
          error.code === "NEW_EMAIL_CODE_REQUIRED"
        ) {
          // The new address's code token ran out: a new code is needed.
          newTempToken = "";
        }
        return (await refreshedIfStale(error)) ?? failure(error, "newCode");
      }
    },
  };
}
