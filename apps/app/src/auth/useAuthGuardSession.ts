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

type GuardStateListener = (state: AuthGuardSession) => void;

// One reader serves every mounted instance. Each instance used to open the
// store and read it on mount and on every session change; with dozens of
// guards mounted, a sign-in queued dozens of SecureStore (Android Keystore)
// round trips and re-rendered every guard once per read, which held the JS
// thread for seconds.
const guardStateListeners = new Set<GuardStateListener>();
let readGeneration = 0;
let pendingRead: Promise<void> | null = null;
let mountedReaders = 0;
let unsubscribeSessionChange: (() => void) | null = null;

async function readGuardState(generation: number): Promise<void> {
  let session: MobileSession | null | undefined = null;

  // Opening the store sits inside the try too: every mounted guard waits on
  // this one read, and a guard that never settles leaves the app on Loading.
  try {
    const sessionStore = await createAvailableSessionStore();
    session = await sessionStore?.getSession();
  } catch {
    session = null;
  }

  if (generation !== readGeneration) {
    return;
  }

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
  if (generation === readGeneration) {
    const next = { isAuthed: usable, ready: true };
    for (const listener of [...guardStateListeners]) {
      listener(next);
    }
  }
}

function startGuardRead(): void {
  const read = readGuardState(++readGeneration);
  pendingRead = read;
  const settle = () => {
    if (pendingRead === read) {
      pendingRead = null;
    }
  };
  void read.then(settle, settle);
}

function retainGuardReader(): () => void {
  mountedReaders += 1;
  if (!unsubscribeSessionChange) {
    // Nobody was listening, so a write may have been missed: read fresh.
    unsubscribeSessionChange = subscribeMobileSessionChange(startGuardRead);
    startGuardRead();
  } else if (!pendingRead) {
    // Guards that mount together share the read already under way.
    startGuardRead();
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
 * Synchronous-on-first-render auth signal for expo-router `Stack.Protected`.
 *
 * The guard prop must be correct the moment the navigator mounts, but the
 * session store is async on native. On web we read `localStorage` synchronously
 * for the INITIAL value (mirroring `createWebSessionStore`'s parse), so the guard
 * is correct on first paint and `ready` is immediately true. On native there is
 * no sync source, so the initial read is async and `ready` flips true once it
 * resolves. After mount we stay reactive to login/logout via
 * `subscribeMobileSessionChange` so the guard updates without a remount. The
 * read is shared by every mounted instance.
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
    const listener: GuardStateListener = (next) => {
      setState((previous) =>
        previous.isAuthed === next.isAuthed && previous.ready === next.ready
          ? previous
          : next,
      );
    };
    guardStateListeners.add(listener);
    const releaseReader = retainGuardReader();

    return () => {
      guardStateListeners.delete(listener);
      releaseReader();
    };
  }, []);

  return state;
}
