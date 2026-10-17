import { useEffect, useState } from "react";
import { Platform } from "react-native";

import {
  clearMobileAppSession,
  createAvailableSessionStore,
  readWebSessionSync,
  subscribeMobileSessionChange,
  summarizeTeardownCauses,
  type MobileSession,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getMobileEnv } from "@mobile/config/env";
import { captureHandledException } from "@mobile/observability/client";

type AuthGuardSession = {
  isAuthed: boolean;
  ready: boolean;
};

/**
 * Synchronous-on-first-render auth signal for expo-router `Stack.Protected`.
 *
 * The guard prop must be correct the moment the navigator mounts, but the
 * session store is async on native. On web we read `localStorage` synchronously
 * for the INITIAL value (mirroring `createWebSessionStore`'s parse), so the guard
 * is correct on first paint and `ready` is immediately true. On native there is
 * no sync source, so the initial read is async and `ready` flips true once it
 * resolves. After mount we stay reactive to login/logout via
 * `subscribeMobileSessionChange` so the guard updates without a remount.
 */
export function useAuthGuardSession(): AuthGuardSession {
  const [state, setState] = useState<AuthGuardSession>(() => {
    const session = readWebSessionSync();
    const env = getMobileEnv();

    // Web: localStorage is synchronous, so the initial read is authoritative.
    // Ask the platform, not for a `window`: React Native defines a global
    // `window` too, and treating native as web made every guarded route start
    // out signed out (ready, not authed) and redirect a signed-in member to a
    // /login the root navigator had already removed — so it fell back to Home.
    if (Platform.OS === "web") {
      return {
        isAuthed: hasUsableMobileSessionToken(session, env.accountDataSource),
        ready: true,
      };
    }

    // Native: no synchronous source — defer to the async read below.
    return { isAuthed: false, ready: false };
  });

  useEffect(() => {
    let cancelled = false;
    let readGeneration = 0;

    async function readSession() {
      const generation = ++readGeneration;
      const sessionStore = await createAvailableSessionStore();
      let session: MobileSession | null | undefined = null;

      try {
        session = await sessionStore?.getSession();
      } catch {
        session = null;
      }

      if (!cancelled && generation === readGeneration) {
        const env = getMobileEnv();
        const usable = hasUsableMobileSessionToken(
          session ?? null,
          env.accountDataSource,
        );

        if (
          !usable &&
          env.accountDataSource === "backend" &&
          typeof session?.access_token === "string" &&
          session.access_token.length > 0
        ) {
          try {
            await clearMobileAppSession({
              expectedAccessToken: session.access_token,
            });
          } catch (error) {
            const causes = summarizeTeardownCauses(error);
            captureHandledException(error, {
              feature: "auth-session",
              step: "stale-session-teardown",
              ...(causes ? { causes } : {}),
            });
          }
        }

        // Session mutations notify this hook and start a newer read. Never let
        // an older async read overwrite that newer account's auth state.
        if (!cancelled && generation === readGeneration) {
          setState({ isAuthed: usable, ready: true });
        }
      }
    }

    void readSession();
    const unsubscribe = subscribeMobileSessionChange(() => {
      void readSession();
    });

    return () => {
      cancelled = true;
      readGeneration += 1;
      unsubscribe();
    };
  }, []);

  return state;
}
