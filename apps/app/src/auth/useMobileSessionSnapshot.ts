import { useEffect, useState } from "react";

import {
  readWebSessionSync,
  subscribeMobileSessionChange,
  type MobileSession,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";

/**
 * Live snapshot of the mobile session. Reads on mount AND re-reads whenever the
 * session is written/cleared (via `subscribeMobileSessionChange`), so the UI —
 * e.g. the header's Sign-in vs account affordance — reflects login/logout without
 * needing a remount.
 *
 * Web initializes from `localStorage` synchronously so first paint already has
 * `session.market` (VN/PH Favorites tab). Native has no sync store, so the first
 * native frame is still null until the effect resolves.
 */
export function useMobileSessionSnapshot(): MobileSession | null {
  const [session, setSession] = useState<MobileSession | null>(
    () => readWebSessionSync(),
  );

  useEffect(() => {
    let cancelled = false;
    let readGeneration = 0;

    async function readSession() {
      const generation = ++readGeneration;
      const sessionStore = await getSharedSessionStore();
      const nextSession = await sessionStore?.getSession();

      if (!cancelled && generation === readGeneration) {
        setSession(nextSession ?? null);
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

  return session;
}
