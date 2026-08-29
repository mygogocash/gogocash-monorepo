import { useEffect, useState } from "react";

import {
  subscribeMobileSessionChange,
  type MobileSession,
} from "@mobile/auth/session";
import {
  readMobileSessionSnapshotCache,
  writeMobileSessionSnapshotCache,
  subscribeMobileSessionSnapshotCache,
} from "@mobile/auth/mobileSessionSnapshotCache";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";

/**
 * Live snapshot of the mobile session. Reads on mount AND re-reads whenever the
 * session is written/cleared (via `subscribeMobileSessionChange`), so the UI —
 * e.g. the header's Sign-in vs account affordance — reflects login/logout without
 * needing a remount.
 *
 * Web initializes from `localStorage` synchronously so first paint already has
 * `session.market` (VN/PH Favorites tab). Native has no sync store, so the first
 * native frame is still null until the effect resolves. After that first read,
 * later hook instances initialize from a module cache so Home does not send
 * the picker `?country=` while a sibling snapshot already knows the market.
 */
export function useMobileSessionSnapshot(): MobileSession | null {
  const [session, setSession] = useState<MobileSession | null>(
    () => readMobileSessionSnapshotCache(),
  );

  useEffect(() => {
    let cancelled = false;
    let readGeneration = 0;

    async function readSession() {
      const generation = ++readGeneration;
      try {
        const sessionStore = await getSharedSessionStore();
        const nextSession = await sessionStore?.getSession();
        if (!cancelled && generation === readGeneration) {
          writeMobileSessionSnapshotCache(nextSession ?? null);
        }
      } catch {
        // Auth already swallows store errors. If we never write, AppProviders
        // waits forever on sessionHydrated and the app never leaves Loading.
        if (!cancelled && generation === readGeneration) {
          writeMobileSessionSnapshotCache(null);
        }
      }
    }

    const unsubscribeCache = subscribeMobileSessionSnapshotCache(() => {
      setSession(readMobileSessionSnapshotCache());
    });

    void readSession();
    const unsubscribe = subscribeMobileSessionChange(() => {
      void readSession();
    });

    return () => {
      cancelled = true;
      readGeneration += 1;
      unsubscribe();
      unsubscribeCache();
    };
  }, []);

  return session;
}
