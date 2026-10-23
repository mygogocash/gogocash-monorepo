import { getApps, initializeApp } from "firebase/app";
import type { FirebaseApp } from "firebase/app";
import {
  browserLocalPersistence,
  getAuth,
  setPersistence,
  signOut,
} from "firebase/auth";
import type { Auth } from "firebase/auth";
import { Platform } from "react-native";

import {
  runAuthProviderLifecycle,
  type AuthProviderLifecycleLease,
} from "@mobile/auth/authProviderLifecycle";
import {
  clearNativeFacebookCleanupPending,
  hasPendingNativeFacebookCleanup,
} from "@mobile/auth/nativeFacebookSessionMarker";
import {
  initializeNativeFacebookSdk,
  logoutNativeFacebookSdk,
} from "@mobile/auth/nativeFacebookSdkInitializer";

// Mirrors the web's src/lib/firebaseClient.ts for the Expo app. Config comes from the
// EXPO_PUBLIC_FIREBASE_* env (inlined by Metro at bundle time) with an expo-constants
// extra fallback — the same resolution order as src/config/env.ts. These are Firebase
// *client* values (they ship in every bundle), not secrets.
type FirebaseClientConfig = {
  apiKey: string;
  appId: string;
  authDomain: string;
  projectId: string;
};

const SAME_ORIGIN_FIREBASE_AUTH_HOSTS = new Set([
  "app.gogocash.co",
  "app-staging.gogocash.co",
  "preview.gogocash.co",
]);

/**
 * Firebase redirect auth stores its pending result in an iframe under
 * `authDomain`. Safari partitions that storage when the helper is on
 * `*.firebaseapp.com`, so account selection succeeds but `getRedirectResult`
 * returns null. Hosted GoGoCash origins proxy `/__/auth/*` to Firebase through
 * nginx, letting the SDK keep redirect state first-party.
 */
export function resolveFirebaseAuthDomain(
  configuredAuthDomain: string,
  currentHostname: string = getCurrentWebHostname(),
): string {
  const normalizedHostname = currentHostname.trim().toLowerCase();
  return SAME_ORIGIN_FIREBASE_AUTH_HOSTS.has(normalizedHostname)
    ? normalizedHostname
    : configuredAuthDomain;
}

function getCurrentWebHostname(): string {
  if (
    Platform.OS !== "web" ||
    typeof window === "undefined" ||
    typeof window.location?.hostname !== "string"
  ) {
    return "";
  }

  return window.location.hostname;
}

function readExtra(key: string): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Constants = require("expo-constants").default as {
      expoConfig?: { extra?: Record<string, unknown> };
    };
    const value = Constants?.expoConfig?.extra?.[key];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

export function getFirebaseClientConfig(): FirebaseClientConfig {
  const configuredAuthDomain =
    process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN ||
    readExtra("firebaseAuthDomain");

  return {
    apiKey:
      process.env.EXPO_PUBLIC_FIREBASE_API_KEY || readExtra("firebaseApiKey"),
    appId:
      process.env.EXPO_PUBLIC_FIREBASE_APP_ID || readExtra("firebaseAppId"),
    authDomain: resolveFirebaseAuthDomain(configuredAuthDomain),
    projectId:
      process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ||
      readExtra("firebaseProjectId"),
  };
}

export function isFirebaseConfigured(): boolean {
  const config = getFirebaseClientConfig();
  return Boolean(
    config.apiKey && config.appId && config.projectId && config.authDomain,
  );
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

function getClientApp(): FirebaseApp {
  if (cachedApp) {
    return cachedApp;
  }
  const existing = getApps()[0];
  if (existing) {
    cachedApp = existing;
    return existing;
  }
  const config = getFirebaseClientConfig();
  if (!config.apiKey) {
    throw new Error(
      "Firebase is not configured — set the EXPO_PUBLIC_FIREBASE_* env values.",
    );
  }
  cachedApp = initializeApp(config);
  return cachedApp;
}

// Web keeps the auto-refreshing ID token alive across reloads via local persistence
// (parity with the web client). Native uses the SDK's default in-memory persistence
// for now — the backend JWT in the SecureStore session carries signed-in state there.
export function getClientAuth(): Auth {
  if (cachedAuth) {
    return cachedAuth;
  }
  const auth = getAuth(getClientApp());
  if (Platform.OS === "web") {
    void setPersistence(auth, browserLocalPersistence).catch(() => {
      // Persistence is best-effort (e.g. private browsing); auth still works in-memory.
    });
  }
  cachedAuth = auth;
  return cachedAuth;
}

// Fresh Firebase ID token for explicit login/link proof exchanges. General API
// calls use the rotatable backend JWT so provider state cannot override the
// active GoGoCash session.
export async function getFirebaseIdToken(
  forceRefresh = false,
): Promise<string | null> {
  try {
    const user = getClientAuth().currentUser;
    if (!user) {
      return null;
    }
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

/**
 * Native phone / Google / Facebook sign in via RNFB plus provider SDKs. Tear
 * those down on logout and report any SDK cleanup failure so
 * the caller cannot emit false-success telemetry.
 *
 * Google Sign-In's JS `configure()` state is process-local. An EAS OTA reload
 * can reset it while SecureStore and the native Google session survive. Restore
 * the SDK configuration before probing that session, even when the new bundle
 * is missing client IDs; the installed native service config remains the
 * fallback and cleanup must not depend on OTA environment completeness.
 */
async function signOutNativeFirebaseClients(): Promise<unknown[]> {
  const errors: unknown[] = [];
  if (Platform.OS === "android" || Platform.OS === "ios") {
    try {
      // The marker is written before any Meta login and survives OTA reloads.
      // It avoids loading an unconfigured SDK in builds that never used
      // Facebook while still cleaning a session created by an older bundle.
      if (await hasPendingNativeFacebookCleanup()) {
        await initializeNativeFacebookSdk();
        await logoutNativeFacebookSdk();
        await clearNativeFacebookCleanupPending();
      }
    } catch (error) {
      errors.push(error);
    }
  }

  try {
    const webClientId =
      process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ?? "";
    const { GoogleSignin } =
      await import("@react-native-google-signin/google-signin");
    const iosClientId =
      process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim() ?? "";
    GoogleSignin.configure({
      ...(webClientId ? { webClientId } : {}),
      ...(iosClientId ? { iosClientId } : {}),
    });
    if (GoogleSignin.hasPreviousSignIn()) {
      await GoogleSignin.signOut();
    }
  } catch (error) {
    errors.push(error);
  }

  try {
    const rnfbAuth = await import("@react-native-firebase/auth");
    await rnfbAuth.signOut(rnfbAuth.getAuth());
  } catch (error) {
    // RNFB's native signOut rejects with auth/no-current-user when no Firebase
    // user is signed in. That is the state logout wants, not a cleanup failure.
    // It is common: a native LINE sign-in never creates a Firebase user, and the
    // SDK drops its user once a revoked session fails to refresh. Counting it
    // turned those logouts into MobileSessionTeardownError and an error toast.
    if (!isNoCurrentFirebaseUserError(error)) {
      errors.push(error);
    }
  }
  return errors;
}

const RNFB_NO_CURRENT_USER_CODE = "auth/no-current-user";

function isNoCurrentFirebaseUserError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === RNFB_NO_CURRENT_USER_CODE;
}

// Sign out of the Firebase client. SECURITY (prod-readiness F5): on web,
// browserLocalPersistence keeps the Firebase user alive across app logout.
// Logout must call this so a lingering provider identity cannot silently
// re-authenticate the previous account on a shared browser. This is a no-op when Firebase is not
// configured; SDK cleanup failures are aggregated so callers cannot report a
// complete logout. The caller clears the ID-token cache separately (that module
// imports this one, so keep this cache-free to avoid a cycle).
//
// On native, phone/Google/Facebook use RNFB — not the JS SDK. Tear down RNFB
// plus both provider SDKs first, and skip the unrelated JS auth client when it was
// never used this process. Configuration-before-probe is defensive SDK state
// restoration after an OTA reload; the native crash root cause remains subject
// to physical-device stack-trace confirmation.
export async function signOutFirebaseClient(
  providerLease?: AuthProviderLifecycleLease,
): Promise<void> {
  return runAuthProviderLifecycle(signOutFirebaseClientOnce, providerLease);
}

async function signOutFirebaseClientOnce(): Promise<void> {
  const errors: unknown[] = [];
  if (Platform.OS !== "web") {
    errors.push(...(await signOutNativeFirebaseClients()));
  }

  if (
    isFirebaseConfigured() &&
    (Platform.OS === "web" || cachedAuth !== null)
  ) {
    try {
      await signOut(getClientAuth());
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, "Firebase provider sign-out failed.");
  }
}
