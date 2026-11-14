import {
  isOtpCodeError,
  sendErrorCopy,
  toSendErrorKind,
} from "@mobile/auth/authSendErrorKind";
import type {
  ConfirmPhoneOtpOptions,
  PhoneOtpConfirmation,
} from "@mobile/auth/firebasePhoneAuth";
import { toValidPhoneE164 } from "@mobile/auth/phoneE164";
import {
  linkVerifiedPhone,
  PHONE_CHANGE_ERROR_COPY,
  PhoneLinkError,
  type PhoneLinkErrorCode,
  proveCurrentPhone,
  readAccountPhone,
} from "@mobile/auth/phoneLink";
import { maskPhoneE164 } from "@mobile/auth/profilePhoneAttempt";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import {
  mobileSessionMatchesIdentity,
  type MobileSessionIdentity,
  type MobileSessionStore,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";

import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";

/**
 * #3665 change phone number, the owner-approved three steps (design canvas
 * v200, look B): 1 a code to the current number, 2 the new number, 3 a code to
 * the new number, which then replaces the old one on the same account.
 *
 * Each code signs in to Firebase now (`freshSignIn`): the typed code is the
 * proof, so a phone sign-in the device already holds never stands in for it
 * (#2816), except an Android auto-verify sign-in newer than the one the device
 * held for this number when this code was requested. The sign-in from an
 * accepted code is kept for this opening only, so
 * a failure the server did not decide (network, 429, 5xx) is tried again
 * without a new code; any other refusal drops it. The proof lives only in this
 * flow's memory, for one opening of the sheet. Nothing here logs, stores or
 * puts in a URL a proof, a token, a code or a number. Before every request the
 * flow re-reads the stored session and stops if it is not the account it
 * started for. The device's copy of the number can be out of date, and the old
 * number may belong to someone else by now, so no code goes out before the
 * account's number is read: when it differs, the session takes it, nothing is
 * sent, and the flow says so (#3665).
 */

export type PhoneChangeStep = "current" | "newNumber" | "newCode";

export type PhoneChangeOutcome =
  | { ok: true }
  | {
      ok: false;
      /** English catalogue copy; the sheet shows it through tc(). */
      message: string;
      /** The step the member goes back to, or null to stay on this one. */
      backTo: PhoneChangeStep | null;
      /** The account has no verified phone: the sheet offers today's Verify Phone page. */
      verifyInstead?: boolean;
      /** The device's number was out of date (#3665): the session took the account's, and the sheet says so once and closes. */
      refreshed?: boolean;
    };

export type SendSms = (phoneE164: string) => Promise<PhoneOtpConfirmation>;

export type PhoneChangeFlow = {
  sendCurrentCode(): Promise<PhoneChangeOutcome>;
  confirmCurrentCode(code: string): Promise<PhoneChangeOutcome>;
  /** `input` is the Thai number as typed ("081 234 5678"). */
  sendNewCode(input: string): Promise<PhoneChangeOutcome>;
  finish(code: string): Promise<PhoneChangeOutcome>;
  /** The masked number the last code went to, or "" before the first send. */
  sentTo(): string;
};

type SessionStore = Pick<
  MobileSessionStore,
  "getSession" | "updateSessionIfAccessTokenMatches"
>;

export type PhoneChangeFlowDeps = {
  accountDataSource: AccountDataSource;
  apiUrl: string;
  /** The account's number on this device (E.164, or a Thai number in its national form). */
  currentPhone: string;
  /** The account the flow started for. */
  owner: MobileSessionIdentity;
  getStore(): Promise<SessionStore | null>;
  sendSms: SendSms;
  /** Signs in to Firebase with the code just sent and returns that sign-in's ID token. */
  confirmSms(
    confirmation: PhoneOtpConfirmation,
    code: string,
    options: ConfirmPhoneOtpOptions,
  ): Promise<{ idToken: string }>;
  fetchImpl?: typeof fetch;
};

const OK: PhoneChangeOutcome = { ok: true };
const E164 = /^\+[1-9]\d{7,14}$/;
/**
 * Every code signs in now: a phone sign-in the device holds never stands in for
 * the typed code, except an Android auto-verify sign-in newer than the one the
 * device held for this number when the code was requested (#3665).
 */
const FRESH: ConfirmPhoneOtpOptions = { freshSignIn: true };

/** The outcome once the device's number has been replaced by the account's (#3665). */
const PHONE_REFRESHED: PhoneChangeOutcome = {
  backTo: null,
  message: COPY.phoneChangeRefreshed,
  ok: false,
  refreshed: true,
};

/** The account's number as E.164: as it is, or a Thai number saved in its national form. */
export function toAccountPhoneE164(value: string): string {
  const trimmed = value.trim();
  if (E164.test(trimmed)) return trimmed;
  return toValidPhoneE164("TH", trimmed.replace(/\D/g, "")) ?? "";
}

/** A server refusal by its code: its words, and the step it sends the member back to. */
function refusal(code: PhoneLinkErrorCode): PhoneChangeOutcome {
  const backTo: PhoneChangeStep | null =
    code === "CURRENT_PHONE_PROOF_REQUIRED"
      ? "current"
      : code === "PHONE_ALREADY_LINKED"
        ? "newNumber"
        : null;
  return {
    backTo,
    message: PHONE_CHANGE_ERROR_COPY[code],
    ok: false,
    ...(code === "NO_CURRENT_PHONE" ? { verifyInstead: true } : {}),
  };
}

/** Anything thrown: a server refusal by its code, a Firebase send or code failure by its kind, else try again. */
function failure(
  error: unknown,
  stage: "send" | "confirm",
): PhoneChangeOutcome {
  if (error instanceof PhoneLinkError) return refusal(error.code);
  const kind = toSendErrorKind(error);
  if (stage === "send" || kind === "rate-limit") {
    return { backTo: null, message: sendErrorCopy[kind], ok: false };
  }
  if (isOtpCodeError(error)) return refusal("PHONE_VERIFICATION_REQUIRED");
  return refusal("AUTH_SERVICE_UNAVAILABLE");
}

/** Only a failure the server did not decide (network, 429, 5xx) or a lost session keeps the sign-in for a retry. */
function keepsSignIn(error: unknown): boolean {
  return (
    !(error instanceof PhoneLinkError) ||
    error.code === "AUTH_SERVICE_UNAVAILABLE" ||
    error.code === "SESSION_REAUTH_REQUIRED"
  );
}

export function createPhoneChangeFlow(
  deps: PhoneChangeFlowDeps,
): PhoneChangeFlow {
  const currentPhone = toAccountPhoneE164(deps.currentPhone);
  const api = { apiUrl: deps.apiUrl, fetchImpl: deps.fetchImpl };
  let confirmation: PhoneOtpConfirmation | null = null;
  let sentToPhone = "";
  let proof = "";
  let newPhone = "";
  /** The Firebase sign-in from the last accepted code, and the number it proves. */
  let signedIn: { idToken: string; phone: string } | null = null;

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
      throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
    }
    return { accessToken: String(session.access_token), store };
  }

  /** Send one code; a new code replaces the last one and the sign-in kept from it. */
  async function send(phoneE164: string): Promise<PhoneChangeOutcome> {
    try {
      await liveSession();
      const sent = await deps.sendSms(phoneE164);
      confirmation = sent;
      sentToPhone = phoneE164;
      signedIn = null;
      return OK;
    } catch (error) {
      return failure(error, "send");
    }
  }

  /**
   * The Firebase sign-in for `phone`: the one kept from an accepted code, or a
   * new one made now with `code`, which spends the code once Firebase takes it.
   */
  async function signInFor(phone: string, code: string): Promise<string> {
    if (signedIn && signedIn.phone === phone) return signedIn.idToken;
    if (!confirmation || !phone || sentToPhone !== phone) {
      throw new PhoneLinkError("PHONE_VERIFICATION_REQUIRED");
    }
    const { idToken } = await deps.confirmSms(confirmation, code, FRESH);
    confirmation = null;
    signedIn = { idToken, phone };
    return idToken;
  }

  /**
   * #3665: the device's number against the account's, read with the stored
   * session. Equal: null. Different: the session takes the account's number
   * (none, when it holds none), what the flow held for the old number is
   * dropped, and the answer is PHONE_REFRESHED. A failed read, an answer for
   * another account, or a session that cannot take the number throws, and
   * nothing was written.
   */
  async function refreshIfStale(): Promise<PhoneChangeOutcome | null> {
    const { accessToken, store } = await liveSession();
    const account = await readAccountPhone({
      ...api,
      backendAccessToken: accessToken,
    });
    if (deps.owner.accountId && account.accountId !== deps.owner.accountId) {
      throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
    }
    if (toAccountPhoneE164(account.phone) === currentPhone) return null;
    const written = await store.updateSessionIfAccessTokenMatches?.(
      accessToken,
      { mobile: account.phone || null },
    );
    if (written !== true) throw new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE");
    proof = "";
    newPhone = "";
    sentToPhone = "";
    confirmation = null;
    signedIn = null;
    return PHONE_REFRESHED;
  }

  /** A refusal that the device's number is out of date: PHONE_REFRESHED when it is, else null and today's refusal stands. */
  async function refreshedAfter(error: unknown) {
    const stale =
      error instanceof PhoneLinkError &&
      (error.code === "CURRENT_PHONE_MISMATCH" ||
        error.code === "NO_CURRENT_PHONE");
    return stale ? refreshIfStale().catch(() => null) : null;
  }

  return {
    sentTo: () => (sentToPhone ? maskPhoneE164(sentToPhone) : ""),

    async sendCurrentCode() {
      // No code goes out before the account's number is read (#3665).
      const stale = await refreshIfStale().catch((error) =>
        failure(error, "send"),
      );
      if (stale) return stale;
      if (!currentPhone) return refusal("NO_CURRENT_PHONE");
      return send(currentPhone);
    },

    async confirmCurrentCode(code) {
      try {
        await liveSession();
        const idToken = await signInFor(currentPhone, code);
        const { accessToken } = await liveSession();
        const issued = await proveCurrentPhone({
          ...api,
          backendAccessToken: accessToken,
          firebaseIdToken: idToken,
        });
        proof = issued.reauthProof;
        signedIn = null;
        return OK;
      } catch (error) {
        if (!keepsSignIn(error)) signedIn = null;
        return (await refreshedAfter(error)) ?? failure(error, "confirm");
      }
    },

    async sendNewCode(input) {
      if (!proof) return refusal("CURRENT_PHONE_PROOF_REQUIRED");
      const next = toValidPhoneE164("TH", input.replace(/\D/g, ""));
      if (!next) {
        return { backTo: null, message: COPY.phoneChangeInvalid, ok: false };
      }
      if (next === currentPhone) {
        return { backTo: null, message: COPY.phoneChangeSame, ok: false };
      }
      const outcome = await send(next);
      if (outcome.ok) newPhone = next;
      return outcome;
    },

    async finish(code) {
      if (!proof) return refusal("CURRENT_PHONE_PROOF_REQUIRED");
      let idToken: string;
      try {
        await liveSession();
        idToken = await signInFor(newPhone, code);
      } catch (error) {
        if (!keepsSignIn(error)) signedIn = null;
        return failure(error, "confirm");
      }
      try {
        const { accessToken, store } = await liveSession();
        const linked = await linkVerifiedPhone({
          ...api,
          backendAccessToken: accessToken,
          firebaseIdToken: idToken,
          reauthProof: proof,
        });
        proof = "";
        signedIn = null;
        try {
          await store.updateSessionIfAccessTokenMatches?.(accessToken, {
            mobile: linked.mobile?.trim() || newPhone,
          });
        } catch {
          // The number changed on the server; the page catches up on the next profile read.
        }
        return OK;
      } catch (error) {
        // A spent or expired proof cannot be used again: back to step 1.
        if (
          error instanceof PhoneLinkError &&
          error.code === "CURRENT_PHONE_PROOF_REQUIRED"
        ) {
          proof = "";
        }
        if (!keepsSignIn(error)) signedIn = null;
        return failure(error, "confirm");
      }
    },
  };
}
