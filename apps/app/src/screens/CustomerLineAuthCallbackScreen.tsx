import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { SocialLinkStepUpClosedError } from "@mobile/account/socialLinkOutcome";
import type { RequestStepUpProof } from "@mobile/auth/addSignInProof";
import {
  clearPendingLineLinkOwnerScope,
  exchangeLineAuth,
  isLineLinkIntent,
  LINE_AUTH_DEFAULT_POST_LINK_PATH,
  LINE_AUTH_DEFAULT_POST_LOGIN_PATH,
  LineAuthExchangeError,
  LineLoginSessionMissingError,
  navigateAfterLineAuthSuccess,
  peekPendingLineLinkOwnerScope,
  resumeLineLogin,
} from "@mobile/auth/lineLogin";
import {
  clearPendingConsent,
  peekPendingAgeAttestation,
} from "@mobile/auth/pendingAgeAttestation";
import {
  consumePendingReferralId,
  peekPendingReferralId,
} from "@mobile/auth/pendingReferral";
import { setPendingLineAuthError } from "@mobile/auth/pendingLineAuthError";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  linkLineAccount,
  SocialLinkError,
} from "@mobile/auth/socialLinkClient";
import {
  buildLoginRedirectWithCallback,
  sanitizeCallbackPath,
} from "@mobile/auth/routeGuard";
import {
  captureMobileAuthIntent,
  isMobileAuthIntentCurrent,
  mobileSessionMatchesIdentity,
  persistMobileSessionIfEmpty,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  runMobileAuthTransition,
} from "@mobile/auth/session";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { useRuntimeLegalRevision } from "@mobile/legal/useRuntimeLegalDocument";
import {
  getRegistrationTermsEvidence,
  type RegistrationTermsEvidence,
} from "@mobile/legal/registrationTermsEvidence";
import { useAddSignInStepUp } from "@mobile/screens/guide/profileInfo/useAddSignInStepUp";

type LineCallbackState =
  | "account-disabled"
  | "account-link-failed"
  | "error"
  | "pending"
  | "provider-unavailable"
  | "session-expired"
  | "success";

const lineCallbackCopy: Record<
  LineCallbackState,
  { body: string; title: string }
> = {
  "account-disabled": {
    body: "This GoGoCash account is disabled. Contact support if you need help.",
    title: "Account unavailable",
  },
  "account-link-failed": {
    body: "We could not link your LINE account. Please try again or contact support.",
    title: "Could not finish LINE sign-in",
  },
  error: {
    body: "Something went wrong. Please try again.",
    title: "Could not sign in with LINE",
  },
  pending: {
    body: "Finishing your secure LINE sign-in.",
    title: "Signing you in with LINE",
  },
  "provider-unavailable": {
    body: "LINE sign-in is temporarily unavailable. Please try again.",
    title: "LINE sign-in is unavailable",
  },
  "session-expired": {
    body: "Return to sign in and try LINE again.",
    title: "LINE sign-in expired",
  },
  success: {
    body: "Your GoGoCash session is ready. Redirecting now.",
    title: "Signed in with LINE",
  },
};

// A Profile-initiated link returns to the same route with `intent=link`. The
// member is ALREADY signed in, so the wording must not suggest a sign-in — and
// on failure it must not send them to the login screen, which would look like
// their session broke.
const lineLinkCopy: Partial<
  Record<LineCallbackState, { body: string; title: string }>
> = {
  "account-link-failed": {
    body: "We couldn't link your LINE account. Please try again from your profile.",
    title: "Could not link LINE",
  },
  error: {
    body: "Something went wrong. Please try again from your profile.",
    title: "Could not link LINE",
  },
  pending: {
    body: "Attaching your LINE account to your GoGoCash profile.",
    title: "Linking your LINE account",
  },
  "session-expired": {
    body: "Your LINE session expired. Start linking again from your profile.",
    title: "LINE linking expired",
  },
  success: {
    body: "Your LINE account is linked. Redirecting now.",
    title: "LINE account linked",
  },
};

// #4417 s3d-2: at most this many "confirm it's you" rounds for one link, as
// the Profile page allows (useSocialLinks).
const MAX_LINE_LINK_STEP_UP_ROUNDS = 2;

export function CustomerLineAuthCallbackScreen() {
  const params = useLocalSearchParams<{
    callbackUrl?: string | string[];
    intent?: string | string[];
  }>();
  const { replace } = useRouter();
  const tc = useCopy();
  const termsRevision = useRuntimeLegalRevision("terms-of-service").revision;
  const registrationTermsEvidence = getRegistrationTermsEvidence(termsRevision);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LineCallbackState>("pending");
  const completionRef = useRef<Promise<void> | null>(null);
  // #6093: whether the member ticked the age box before leaving for LINE, read
  // from the pending flag once, on the first attempt. Every end of an attempt
  // drops that flag, so a "Try again" sends this value: storage no longer holds it.
  const ageAttestedRef = useRef<boolean | null>(null);
  // #4417 s3d-2: this page's own "Confirm it's you" sheet, for a link the
  // server asks to confirm. The latest requester is used.
  const stepUp = useAddSignInStepUp();
  const requestProofRef = useRef<RequestStepUpProof>(stepUp.requestProof);
  requestProofRef.current = stepUp.requestProof;
  const isLinkIntent = isLineLinkIntent(params.intent);
  const callbackPath = useMemo(
    () =>
      sanitizeCallbackPath(
        normalizeParam(params.callbackUrl),
        isLinkIntent
          ? LINE_AUTH_DEFAULT_POST_LINK_PATH
          : LINE_AUTH_DEFAULT_POST_LOGIN_PATH,
      ),
    [isLinkIntent, params.callbackUrl],
  );
  const signInHref = useMemo(
    () => buildLoginRedirectWithCallback(callbackPath),
    [callbackPath],
  );

  useEffect(() => {
    let cancelled = false;
    const completion =
      completionRef.current ??
      (isLinkIntent
        ? completeLineLink(getMobileEnv().apiUrl, (request) =>
            requestProofRef.current(request),
          )
        : completeLineCallback(
            getMobileEnv().apiUrl,
            (ageAttestedRef.current ??= peekPendingAgeAttestation()),
            registrationTermsEvidence,
          ));
    completionRef.current = completion;

    void completion.then(
      () => {
        if (cancelled) {
          return;
        }
        setState("success");
        playHaptic("saveLanded");
        navigateAfterLineAuthSuccess(callbackPath, (href) => {
          replace(href as never);
        });
      },
      (error: unknown) => {
        if (cancelled) {
          return;
        }
        // #4417 s3d-2: the member closed "Confirm it's you". Nothing was linked
        // and nothing needs saying, as on the Profile page: back to where the
        // link started.
        if (error instanceof SocialLinkStepUpClosedError) {
          replace(callbackPath as never);
          return;
        }
        const failureState = toLineCallbackFailureState(error);
        setState(failureState);
        // Sign-in failures: park copy for /login so the toast flash is not the
        // only signal (#1053). Link-intent stays on profile — do not sticky-park.
        if (!isLinkIntent) {
          const failureCopy = lineCallbackCopy[failureState];
          setPendingLineAuthError({
            body: failureCopy.body,
            kind: failureState,
            title: failureCopy.title,
          });
        }
        playHaptic("saveFailed");
      },
    );

    return () => {
      cancelled = true;
    };
  }, [attempt, callbackPath, isLinkIntent, replace]);

  const retry = useCallback(() => {
    completionRef.current = null;
    setState("pending");
    setAttempt((current) => current + 1);
  }, []);

  const retryable =
    state === "account-link-failed" ||
    state === "error" ||
    state === "provider-unavailable";
  const copy =
    (isLinkIntent ? lineLinkCopy[state] : undefined) ?? lineCallbackCopy[state];
  // On the link path the member is still signed in, so the way out is their
  // profile. Sign-in stays available for a genuine re-auth (session-expired).
  const backToProfile = {
    href: LINE_AUTH_DEFAULT_POST_LINK_PATH,
    label: tc("Back to profile"),
  };
  const backToSignIn = { href: signInHref, label: tc("Back to sign in") };

  return (
    <>
      <CustomerRouteState
        action={
          retryable
            ? { label: tc("Try again"), onPress: retry }
            : state === "account-disabled" || state === "session-expired"
              ? isLinkIntent && state === "session-expired"
                ? backToProfile
                : backToSignIn
              : undefined
        }
        body={tc(copy.body)}
        loadingPresentation="status"
        secondaryAction={
          retryable
            ? isLinkIntent
              ? backToProfile
              : backToSignIn
            : isLinkIntent && state === "session-expired"
              ? backToSignIn
              : undefined
        }
        testID="line-auth-callback-state"
        title={tc(copy.title)}
        variant={
          state === "pending"
            ? "loading"
            : state === "success"
              ? "success"
              : state === "session-expired"
                ? "unauthenticated"
                : "error"
        }
      />
      {stepUp.sheet}
    </>
  );
}

/**
 * Sign-in path: trade the LINE credential for a GoGoCash session.
 *
 * The pending age and privacy flags only exist to cross the redirect to LINE
 * (#1009), and this page is where that trip ends. Nothing here starts another
 * redirect (`resumeLineLogin` never calls `liff.login()`), so every way out of
 * this function is the end of the attempt and drops both flags; left set, they
 * pre-tick the boxes for the next person to open sign-in in this tab (#6093).
 * A reload in the middle never reaches the `finally`, so the flags survive it.
 * A retry runs after they are gone, so the attestation arrives as `ageAttested`,
 * read by the screen before the first attempt.
 */
async function completeLineCallback(
  apiUrl: string,
  ageAttested: boolean,
  termsEvidence?: RegistrationTermsEvidence,
): Promise<void> {
  try {
    const intentGeneration = captureMobileAuthIntent();
    const { accessToken, profile } = await resumeLineLogin();
    // Web LINE login finishes here, not on the auth screen: `requestLineLogin()`
    // navigated the document away, so the pending referral has to be re-read from
    // storage on the way back or the whole web LINE route credits nobody.
    const referralId = (await peekPendingReferralId()) ?? undefined;
    const session = await exchangeLineAuth({
      accessToken,
      ...(ageAttested ? { ageAttested: true, termsEvidence } : {}),
      apiUrl,
      profile,
      referralId,
    });
    if (referralId && session.is_new_user === true) {
      await consumePendingReferralId();
    }
    // Prefer LINE profile fields when the API user row is still sparse.
    if (!session.username && profile.displayName) {
      session.username = profile.displayName;
    }
    if (!session.avatar_url && profile.pictureUrl) {
      session.avatar_url = profile.pictureUrl;
    }
    await runMobileAuthTransition(async (transitionLease) => {
      if (!isMobileAuthIntentCurrent(intentGeneration)) {
        throw new Error(
          "A newer authentication action superseded this callback.",
        );
      }
      if (!(await persistMobileSessionIfEmpty(session, transitionLease))) {
        throw new Error("A newer signed-in session already owns this device.");
      }
    });
  } finally {
    clearPendingConsent();
  }
}

/**
 * Link path: the LIFF credential is attached to the session the member already
 * holds. Nothing is persisted locally — the account row changed server-side, and
 * the Profile section re-reads `/auth/social-links` when it mounts.
 *
 * #4417 s3d-2: while a server switch is on, the link may ask "confirm it's
 * you" first. Step 1 runs here, in this page's sheet, after the return from
 * LINE, and the same LIFF token then goes again with the proof: the server
 * checks it with LINE on every try and never burns it. The proof lives only
 * in this call, so it never crosses the LINE redirect and is never stored.
 */
async function completeLineLink(
  apiUrl: string,
  requestProof: RequestStepUpProof,
): Promise<void> {
  const { accessToken, profile } = await resumeLineLogin();
  const pendingOwnerScope = peekPendingLineLinkOwnerScope();
  const store = await getSharedSessionStore();
  const session = await store?.getSession();
  const requestIdentity = resolveMobileSessionIdentity(session);
  const currentOwnerScope = resolveMobileSessionAccountScope(requestIdentity);
  if (
    !pendingOwnerScope ||
    !store ||
    !session ||
    !requestIdentity ||
    currentOwnerScope !== pendingOwnerScope ||
    !hasUsableMobileSessionToken(session, getMobileEnv().accountDataSource)
  ) {
    clearPendingLineLinkOwnerScope();
    throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
  }

  // Round 0 is today's request. After step 1 the proof goes only with the
  // account that started the link, and with its current token.
  let backendAccessToken = requestIdentity.accessToken;
  let reauthProof: string | undefined;
  for (let round = 0; ; round += 1) {
    try {
      await linkLineAccount({
        apiUrl,
        backendAccessToken,
        idLine: profile.userId,
        lineAccessToken: accessToken,
        ...(reauthProof ? { reauthProof } : {}),
      });
      break;
    } catch (error) {
      if (
        !(error instanceof SocialLinkError) ||
        (error.code !== "STEP_UP_REQUIRED" &&
          error.code !== "SUPPORT_REQUIRED") ||
        round >= MAX_LINE_LINK_STEP_UP_ROUNDS
      ) {
        throw error;
      }
      const proof = await requestProof({
        again: reauthProof !== undefined,
        purpose: "line_link",
        support: error.code === "SUPPORT_REQUIRED",
      });
      if (!proof) {
        clearPendingLineLinkOwnerScope();
        throw new SocialLinkStepUpClosedError();
      }
      const current = await store.getSession();
      if (
        !current ||
        !mobileSessionMatchesIdentity(current, requestIdentity) ||
        !hasUsableMobileSessionToken(current, getMobileEnv().accountDataSource)
      ) {
        clearPendingLineLinkOwnerScope();
        throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
      }
      backendAccessToken = String(current.access_token);
      reauthProof = proof;
    }
  }
  if (!mobileSessionMatchesIdentity(await store.getSession(), requestIdentity)) {
    clearPendingLineLinkOwnerScope();
    throw new SocialLinkError("SESSION_REAUTH_REQUIRED");
  }
  clearPendingLineLinkOwnerScope();
}

function toLineCallbackFailureState(error: unknown): LineCallbackState {
  if (error instanceof SocialLinkError) {
    if (error.code === "SESSION_REAUTH_REQUIRED") {
      return "session-expired";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "provider-unavailable";
    }
    return "account-link-failed";
  }
  if (error instanceof LineLoginSessionMissingError) {
    return "session-expired";
  }
  if (error instanceof LineAuthExchangeError) {
    if (error.kind === "session-expired") {
      return "session-expired";
    }
    if (error.kind === "account-disabled") {
      return "account-disabled";
    }
    if (error.kind === "provider-unavailable") {
      return "provider-unavailable";
    }
    if (error.kind === "account-link-failed") {
      return "account-link-failed";
    }
  }

  return "error";
}

function normalizeParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return value[0] ?? "";
  }

  return value ?? "";
}
