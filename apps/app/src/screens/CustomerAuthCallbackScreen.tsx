import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";

import {
  persistMobileSessionIfEmpty,
  runMobileAuthTransition,
  type MobileSession,
} from "@mobile/auth/session";
import {
  consumePendingMobileAuthHandoff,
  requirePendingMobileAuthHandoff,
} from "@mobile/auth/nativeSocialBrowserHandoff";
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import {
  CustomerRouteState,
  type CustomerRouteStateVariant,
} from "@mobile/components/CustomerRouteState";
import { getMobileEnv, isProductionMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";

type CallbackState = "error" | "missing" | "pending" | "success";

export function CustomerAuthCallbackScreen() {
  const params = useLocalSearchParams<{
    callbackUrl?: string | string[];
    code?: string | string[];
    state?: string | string[];
    token?: string | string[];
  }>();
  const router = useRouter();
  const tc = useCopy();
  const [state, setState] = useState<CallbackState>("pending");
  const callbackUrl = useMemo(
    () => sanitizeCallbackPath(normalizeParam(params.callbackUrl)),
    [params.callbackUrl]
  );
  const code = useMemo(() => normalizeParam(params.code), [params.code]);
  const providerState = useMemo(() => normalizeParam(params.state), [params.state]);
  const token = useMemo(() => normalizeTokenParam(params.token), [params.token]);

  useEffect(() => {
    let cancelled = false;

    async function completeTokenHandoff() {
      if (!code && !token) {
        setState("missing");
        return;
      }

      try {
        let destination = callbackUrl;
        let callbackSession: MobileSession;
        if (code) {
          const pending = await requirePendingMobileAuthHandoff(providerState);
          callbackSession = await exchangeMobileAuthCode({
            code,
            codeVerifier: pending.verifier,
            state: providerState,
          });
          // Finalize under the same short auth-transition lease as logout. The
          // provider network exchange remains outside the mutex, while logout
          // can invalidate the pending attempt and deterministically win.
          await runMobileAuthTransition(async (transitionLease) => {
            const activePending =
              await requirePendingMobileAuthHandoff(providerState);
            await consumePendingMobileAuthHandoff(providerState);
            if (
              !(await persistMobileSessionIfEmpty(
                callbackSession,
                transitionLease,
              ))
            ) {
              throw new Error("A newer signed-in session already owns this device.");
            }
            destination = activePending.callbackPath;
          });
        } else {
          callbackSession = createDevRawTokenSession(token);
          await persistCallbackSession(callbackSession);
        }

        if (cancelled) {
          return;
        }

        setState("success");
        router.replace(destination as never);
      } catch {
        if (!cancelled) {
          setState("error");
        }
      }
    }

    void completeTokenHandoff();

    return () => {
      cancelled = true;
    };
  }, [callbackUrl, code, providerState, router, token]);

  // Native haptic feedback, gated to fire once per status transition (this effect
  // re-runs only when `state` changes, not on every render): a success cue when
  // the token handoff completes, an error cue on the expired/failed terminal
  // states. No-op on web; failures are swallowed inside the haptics wrapper.
  useEffect(() => {
    if (state === "success") {
      playHaptic("saveLanded");
    } else if (state === "error" || state === "missing") {
      playHaptic("saveFailed");
    }
  }, [state]);

  return (
    <CustomerRouteState
      action={
        state === "error" || state === "missing"
          ? { href: "/login", label: tc("Back to sign in") }
          : undefined
      }
      body={tc(getBody(state))}
      loadingPresentation="status"
      title={tc(getTitle(state))}
      variant={getRouteStateVariant(state)}
    />
  );
}

function normalizeTokenParam(token: string | string[] | undefined) {
  const normalizedToken = normalizeParam(token);

  return validateCallbackToken(normalizedToken) ? normalizedToken : "";
}

function normalizeParam(value: string | string[] | undefined) {
  if (Array.isArray(value)) {
    return value[0] ?? "";
  }

  return value ?? "";
}

function validateCallbackToken(token: string) {
  return token.length > 0 && token.length <= 4096 && !/[\u0000-\u001F\u007F]/.test(token);
}

async function exchangeMobileAuthCode({
  code,
  codeVerifier,
  state,
}: {
  code: string;
  codeVerifier: string;
  state: string;
}): Promise<MobileSession> {
  if (
    !/^[0-9a-f]{64}$/i.test(code) ||
    !/^[0-9a-f]{64}$/i.test(codeVerifier) ||
    !/^[0-9a-f]{32}$/i.test(state)
  ) {
    throw new Error("Invalid auth callback code.");
  }

  const env = getMobileEnv();
  const response = await fetch(`${env.apiUrl.replace(/\/+$/, "")}/auth/mobile/callback`, {
    body: JSON.stringify({ code, code_verifier: codeVerifier, state }),
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    method: "POST",
  });

  reportMaintenancePauseFromResponse(response);
  if (!response.ok) {
    throw new Error("Auth callback exchange failed.");
  }

  const session = (await response.json()) as MobileSession;

  if (!session || typeof session.access_token !== "string" || !session.access_token) {
    throw new Error("Auth callback exchange returned an invalid session.");
  }

  return session;
}

function createDevRawTokenSession(validatedToken: string): MobileSession {
  const env = getMobileEnv();

  if (
    isProductionMobileEnv(env) ||
    process.env.EXPO_PUBLIC_ENABLE_DEV_RAW_AUTH_CALLBACK !== "1"
  ) {
    throw new Error("Raw token callback is disabled.");
  }

  if (!validateCallbackToken(validatedToken)) {
    throw new Error("Invalid auth callback token.");
  }

  return {
    access_token: validatedToken,
    auth_flow: "telegram",
    email: "",
    provider: "firebase",
  } satisfies MobileSession;
}

async function persistCallbackSession(callbackSession: MobileSession) {
  if (!(await persistMobileSessionIfEmpty(callbackSession))) {
    throw new Error("A newer signed-in session already owns this device.");
  }
}

function getTitle(state: CallbackState) {
  if (state === "success") {
    return "Signed in";
  }

  if (state === "missing") {
    return "Sign-in link expired";
  }

  if (state === "error") {
    return "Sign-in failed";
  }

  return "Signing you in";
}

function getBody(state: CallbackState) {
  if (state === "success") {
    return "Your Firebase session was saved. Redirecting to GoGoCash.";
  }

  if (state === "missing") {
    return "Open the latest sign-in link and try again.";
  }

  if (state === "error") {
    return "We couldn't finish signing you in. Open the latest sign-in link and try again.";
  }

  return "Saving your Firebase token and preparing your GoGoCash session.";
}

function getRouteStateVariant(state: CallbackState): CustomerRouteStateVariant {
  if (state === "error") {
    return "error";
  }

  if (state === "missing") {
    return "unauthenticated";
  }

  if (state === "success") {
    return "success";
  }

  return "loading";
}
