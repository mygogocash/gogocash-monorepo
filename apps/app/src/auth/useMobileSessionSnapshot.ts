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

// One reader serves every mounted instance. Each instance used to read the
// store itself on mount and on every session change; with dozens mounted, a
// sign-in queued dozens of SecureStore (Android Keystore) reads and re-rendered
// every consumer once per read, which held the JS thread for seconds.
let readGeneration = 0;
let pendingRead: Promise<void> | null = null;
let mountedReaders = 0;
let unsubscribeSessionChange: (() => void) | null = null;

function readSessionIntoCache(): Promise<void> {
  const generation = ++readGeneration;
  const read = (async () => {
    try {
      const sessionStore = await getSharedSessionStore();
      const nextSession = await sessionStore?.getSession();
      if (generation === readGeneration) {
        writeMobileSessionSnapshotCache(nextSession ?? null);
      }
    } catch {
      // Auth already swallows store errors. If we never write, AppProviders
      // waits forever on sessionHydrated and the app never leaves Loading.
      if (generation === readGeneration) {
        writeMobileSessionSnapshotCache(null);
      }
    }
  })();
  pendingRead = read;
  const settle = () => {
    if (pendingRead === read) {
      pendingRead = null;
    }
  };
  void read.then(settle, settle);
  return read;
}

function retainSessionReader(): () => void {
  mountedReaders += 1;
  if (!unsubscribeSessionChange) {
    // Nobody was listening, so the cache may have missed a write: read fresh.
    unsubscribeSessionChange = subscribeMobileSessionChange(() => {
      void readSessionIntoCache();
    });
    void readSessionIntoCache();
  } else if (!pendingRead) {
    // Instances that mount together share the read already under way.
    void readSessionIntoCache();
  }

  return () => {
    mountedReaders -= 1;
    if (mountedReaders === 0 && unsubscribeSessionChange) {
      unsubscribeSessionChange();
      unsubscribeSessionChange = null;
    }
  };
}

/**
 * Live snapshot of the mobile session. Reads on mount AND re-reads whenever the
 * session is written/cleared (via `subscribeMobileSessionChange`), so the UI —
 * e.g. the header's Sign-in vs account affordance — reflects login/logout without
 * needing a remount. The read is shared by every mounted instance.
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
    const unsubscribeCache = subscribeMobileSessionSnapshotCache(() => {
      setSession(readMobileSessionSnapshotCache());
    });
    // The cache may have moved between the first render and this effect.
    setSession(readMobileSessionSnapshotCache());
    const releaseReader = retainSessionReader();

    return () => {
      releaseReader();
      unsubscribeCache();
    };
  }, []);

  return session;
}
