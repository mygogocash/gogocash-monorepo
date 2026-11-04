import { useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { trackLogout } from "@mobile/analytics/events";
import { clearPendingShopNowIntent } from "@mobile/auth/shopNowIntent";
import {
  clearMobileAppSession,
  didClearAuthoritativeMobileSession,
  summarizeTeardownCauses,
} from "@mobile/auth/session";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { playHaptic } from "@mobile/lib/hapticMoment";
import {
  captureHandledException,
  resetObservabilityIdentity,
} from "@mobile/observability/client";
import { unregisterCurrentPlatformPushDevice } from "@mobile/push/pushRegistration";

/**
 * Shared logout for the mobile profile hub and the desktop profile sidebar.
 * Tears down the secure session, the React Query cache, and the observability
 * identity, then returns to `/login`. Extracted so both surfaces stay DRY.
 */
export type MobileLogoutOptions = {
  /** Atomically refuse teardown when a newer credential owns the session. */
  expectedAccessToken?: string;
};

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
      // BEFORE the session teardown, deliberately. The unregister call
      // authenticates with the session that is about to be cleared, so running
      // it afterwards silently no-ops and leaves this device registered to the
      // outgoing member. On a shared handset that means the NEXT person to sign
      // in receives the previous account's balance and withdrawal
      // notifications.
      //
      // Awaited but never allowed to fail the sign-out: a member who wants out
      // gets out. `unregisterCurrentPlatformPushDevice` discovers the current
      // native token or web subscription even after a process restart and
      // resolves false when nothing was registered, which is the common case
      // while push is still behind its fail-closed flag. The server-side
      // token-ownership transfer is the backstop if this call is ever lost.
      await unregisterCurrentPlatformPushDevice();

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
        // protected screens. Suppress success telemetry because a provider or
        // background credential still needs operator diagnosis.
        queryClient.clear();
        // UX-10-AC06 — a pending Shop Now must not survive into the next
        // account's session on a shared handset.
        clearPendingShopNowIntent();
        resetObservabilityIdentity();
        router.replace("/login" as never);
        return;
      }

      // A logout event must describe a completed session clear. The
      // observability identity is still available until the reset below, so
      // the successful event remains attributable without producing
      // false-success telemetry when SecureStore refuses deletion.
      trackLogout(null, { trigger: "user" });
      // Silent by policy: leaving is not good news to celebrate.
      playHaptic("signedOut");
      queryClient.clear();
      // UX-10-AC06 — same teardown as the partial-cleanup path above.
      clearPendingShopNowIntent();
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
