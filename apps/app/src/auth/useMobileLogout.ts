import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { trackLogout } from "@mobile/analytics/events";
import {
  clearMobileAppSession,
  didClearAuthoritativeMobileSession,
} from "@mobile/auth/session";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { haptics } from "@mobile/lib/haptics";
import {
  captureHandledException,
  resetObservabilityIdentity,
} from "@mobile/observability/client";

/**
 * Shared logout for the mobile profile hub and the desktop profile sidebar.
 * Tears down the secure session, the React Query cache, and the observability
 * identity, then returns to `/login`. Extracted so both surfaces stay DRY.
 */
export type MobileLogoutOptions = {
  /** Atomically refuse teardown when a newer credential owns the session. */
  expectedAccessToken?: string;
};

/**
 * clearMobileAppSession reports provider-teardown failures as a
 * MobileSessionTeardownError (an AggregateError) whose `.errors` name the
 * provider that actually broke — Firebase sign-out, the Firebase id-token
 * cache, the GoGoTrack monitor, or LINE/LIFF. Neither Sentry nor PostHog
 * serialises AggregateError.errors, so telemetry only ever carried the generic
 * parent message and a partial logout was undiagnosable in production.
 * Flatten the causes into the handled-exception context.
 *
 * Returns undefined rather than an empty array so a non-aggregate error keeps
 * its existing context shape exactly.
 */
function summarizeTeardownCauses(error: unknown): readonly string[] | undefined {
  if (!(error instanceof AggregateError) || !Array.isArray(error.errors)) {
    return undefined;
  }
  const causes = error.errors.map((cause) =>
    cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
  );
  return causes.length > 0 ? causes : undefined;
}

export function useMobileLogout(): {
  logout: (options?: MobileLogoutOptions) => Promise<void>;
  pending: boolean;
} {
  const queryClient = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const tc = useCopy();
  const [pending, setPending] = useState(false);

  const logout = async (options: MobileLogoutOptions = {}) => {
    setPending(true);
    try {
      // clearMobileAppSession is the DRY chokepoint for every logout path — it
      // clears the secure/web session stores, signs out the Firebase client
      // (F5) AND disables the native GoGoTrack background monitor (F5b). No
      // per-caller teardown is needed here.
      try {
        const sessionCleared = options.expectedAccessToken
          ? await clearMobileAppSession({
              expectedAccessToken: options.expectedAccessToken,
            })
          : await clearMobileAppSession();
        if (sessionCleared === false) {
          return;
        }
      } catch (error) {
        const causes = summarizeTeardownCauses(error);
        captureHandledException(error, {
          feature: "auth-logout",
          step: "session-clear",
          ...(causes ? { causes } : {}),
        });
        toast.show(tc(toastErrorMessages.requestFailed));
        if (!didClearAuthoritativeMobileSession(error)) {
          return;
        }

        // The backend JWT is gone, so complete local privacy cleanup and leave
        // protected screens. Suppress success telemetry/haptics because a
        // provider or background credential still needs operator diagnosis.
        queryClient.clear();
        resetObservabilityIdentity();
        router.replace("/login" as never);
        return;
      }

      // A logout event and success haptic must describe a completed session
      // clear. The observability identity is still available until the reset
      // below, so the successful event remains attributable without producing
      // false-success telemetry when SecureStore refuses deletion.
      trackLogout(null, { trigger: "user" });
      void haptics.success();
      queryClient.clear();
      resetObservabilityIdentity();
      router.replace("/login" as never);
    } finally {
      // Always clear the spinner — otherwise a failed teardown leaves the
      // logout control stuck in its pending state until the surface remounts.
      setPending(false);
    }
  };

  return { logout, pending };
}
