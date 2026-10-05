import type { MobileSessionField } from "@mobile/config/mobileAppConfig";
import { Platform } from "react-native";
import {
  runAuthProviderLifecycle,
  type AuthProviderLifecycleLease,
} from "@mobile/auth/authProviderLifecycle";
import { DEMO_MOBILE_SESSION_TOKEN } from "@mobile/auth/sessionValidity";
import { loadFirebaseClient } from "@mobile/auth/loadFirebaseAuth";

export type MobileSession = Partial<
  Record<MobileSessionField, string | boolean | null>
>;

export type MobileSessionIdentity = {
  accessToken: string;
  accountId: string | null;
};

function readUnverifiedMobileSessionJwtClaims(
  session:
    | Pick<MobileSession, "access_token">
    | MobileSessionIdentity
    | null
    | undefined,
): Record<string, unknown> | null {
  const rawToken =
    "accessToken" in (session ?? {})
      ? (session as MobileSessionIdentity).accessToken
      : (session as Pick<MobileSession, "access_token"> | null | undefined)
          ?.access_token;
  const accessToken = typeof rawToken === "string" ? rawToken.trim() : "";
  const payload = accessToken.split(".")[1];
  if (!payload || typeof globalThis.atob !== "function") {
    return null;
  }

  try {
    const base64 = payload.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const claims = JSON.parse(globalThis.atob(padded)) as unknown;
    return claims && typeof claims === "object" && !Array.isArray(claims)
      ? (claims as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a non-secret local namespace for account-scoped UI/query state.
 * The JWT claim is intentionally unverified because this never authorizes a
 * request; the API still verifies the bearer token. Raw credentials must never
 * enter React keys, query keys, logs, or devtools metadata.
 */
export function resolveMobileSessionAccountScope(
  session:
    | Pick<MobileSession, "_id" | "access_token">
    | MobileSessionIdentity
    | null
    | undefined,
): string | null {
  const directAccountId =
    "accountId" in (session ?? {})
      ? (session as MobileSessionIdentity).accountId
      : (session as Pick<MobileSession, "_id"> | null | undefined)?._id;
  if (typeof directAccountId === "string" && directAccountId.trim()) {
    return directAccountId.trim();
  }

  const claims = readUnverifiedMobileSessionJwtClaims(session);
  if (claims) {
    for (const claim of [
      claims.sub,
      claims.userId,
      claims.user_id,
      claims._id,
    ]) {
      if (typeof claim === "string" && claim.trim()) {
        return `jwt-sub:${claim.trim()}`;
      }
    }
  }

  return null;
}

/** Firebase principal bound into the backend JWT; local correlation only. */
export function resolveMobileSessionFirebaseId(
  session:
    | Pick<MobileSession, "access_token">
    | MobileSessionIdentity
    | null
    | undefined,
): string | null {
  const firebaseId = readUnverifiedMobileSessionJwtClaims(session)?.firebaseId;
  return typeof firebaseId === "string" && firebaseId.trim()
    ? firebaseId.trim()
    : null;
}

export function resolveMobileSessionIdentity(
  session: MobileSession | null | undefined,
): MobileSessionIdentity | null {
  const accessToken =
    typeof session?.access_token === "string"
      ? session.access_token.trim()
      : "";
  if (!accessToken) {
    return null;
  }

  const accountId =
    typeof session?._id === "string" && session._id.trim()
      ? session._id.trim()
      : null;
  return { accessToken, accountId };
}

export function mobileSessionMatchesIdentity(
  session: MobileSession | null | undefined,
  identity: MobileSessionIdentity,
): boolean {
  const currentAccessToken =
    typeof session?.access_token === "string"
      ? session.access_token.trim()
      : "";
  if (!currentAccessToken) {
    return false;
  }

  if (identity.accountId) {
    return (
      typeof session?._id === "string" &&
      session._id.trim() === identity.accountId
    );
  }

  if (currentAccessToken === identity.accessToken) {
    return true;
  }

  // Some legacy/backend responses omit `_id`. A normal refresh must not turn
  // the same account into a false account-switch, so JWT-backed sessions may
  // fall back to their stable non-secret subject namespace. Opaque tokens stay
  // strict because there is no safe account-level value to compare.
  const expectedScope = resolveMobileSessionAccountScope(identity);
  const currentScope = resolveMobileSessionAccountScope(session);
  return expectedScope !== null && currentScope === expectedScope;
}

export type MobileSessionStore = {
  clearSessionIfAccessTokenMatches?: (
    expectedAccessToken: string,
  ) => Promise<boolean> | boolean;
  getSession: () => Promise<MobileSession | null>;
  setSession: (session: MobileSession) => Promise<void> | void;
  updateSessionIfAccessTokenMatches?: (
    expectedAccessToken: string,
    updates: MobileSession,
  ) => Promise<boolean> | boolean;
  setSessionIfEmpty?: (session: MobileSession) => Promise<boolean> | boolean;
  clearSession: () => Promise<void> | void;
};

export type SecureStoreLike = {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void> | void;
  deleteItemAsync: (key: string) => Promise<void> | void;
};

export const mobileSessionStorageKey = "gogocash.mobile.session.v1";

/**
 * Read + parse the persisted session from `localStorage` synchronously. Mirrors
 * the parse in `createWebSessionStore` (JSON-parse, reject non-object/array).
 * Returns null on any failure (unavailable storage, sandboxed iframe, bad JSON).
 * Native has no sync source — this always returns null there.
 */
export function readWebSessionSync(): MobileSession | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const storedValue = window.localStorage.getItem(mobileSessionStorageKey);

    if (!storedValue) {
      return null;
    }

    const parsed = JSON.parse(storedValue) as unknown;

    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as MobileSession)
      : null;
  } catch {
    return null;
  }
}

export class MobileSessionTeardownError extends AggregateError {
  readonly sessionCleared: boolean;

  constructor(errors: Iterable<unknown>, sessionCleared: boolean) {
    super(
      errors,
      sessionCleared
        ? "The app session was cleared, but provider cleanup was incomplete."
        : "Could not clear the saved session. Please try again.",
    );
    this.name = "MobileSessionTeardownError";
    this.sessionCleared = sessionCleared;
  }
}

export function didClearAuthoritativeMobileSession(error: unknown): boolean {
  return error instanceof MobileSessionTeardownError && error.sessionCleared;
}

/**
 * Flatten a teardown error's causes into strings safe to attach to telemetry.
 *
 * `AggregateError.errors` is a non-enumerable own property, so PostHog does
 * not serialise it — a report carries only the generic parent message
 * and a partial logout is undiagnosable in production. Teardown touches four
 * providers (Firebase sign-out, the Firebase id-token cache, the GoGoTrack
 * monitor, LINE/LIFF); without this the operator sees four candidates and no
 * way to tell which one broke.
 *
 * This lives beside MobileSessionTeardownError rather than in one caller
 * because three separate paths report it — explicit logout, the 401 teardown in
 * the shared API client, and the stale-session sweep in the auth guard — and a
 * flattener that only one of them remembers to call reproduces the exact blind
 * spot it exists to remove.
 *
 * Returns undefined rather than an empty array so a non-aggregate error keeps
 * its existing context shape exactly.
 */
export function summarizeTeardownCauses(
  error: unknown,
): readonly string[] | undefined {
  if (!(error instanceof AggregateError) || !Array.isArray(error.errors)) {
    return undefined;
  }
  const causes = error.errors.map((cause) =>
    cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause),
  );
  return causes.length > 0 ? causes : undefined;
}

type MobileSessionChangeListener = () => void;
const mobileSessionChangeListeners = new Set<MobileSessionChangeListener>();
let sessionStoreMutationTail: Promise<void> = Promise.resolve();
let mobileAuthTransitionTail: Promise<void> = Promise.resolve();
let mobileAuthIntentGeneration = 0;

export type MobileAuthTransitionLease = {
  readonly id: symbol;
};

let activeMobileAuthTransitionLease: MobileAuthTransitionLease | null = null;

/** Start an explicit login/logout intent and invalidate older async attempts. */
export function beginMobileAuthIntent(): number {
  mobileAuthIntentGeneration += 1;
  return mobileAuthIntentGeneration;
}

/** Snapshot used by ambient/background auth before doing external work. */
export function captureMobileAuthIntent(): number {
  return mobileAuthIntentGeneration;
}

export function isMobileAuthIntentCurrent(generation: number): boolean {
  return generation === mobileAuthIntentGeneration;
}

/**
 * Serialize authoritative session finalization and teardown. Provider SDK
 * mutations use the separate auth-provider lifecycle queue; login only holds
 * this short lease for its generation-checked commit, while logout holds it
 * through teardown so a stale callback cannot restore the cleared session.
 */
export function runMobileAuthTransition<T>(
  operation: (lease: MobileAuthTransitionLease) => Promise<T> | T,
): Promise<T> {
  const run = async () => {
    const lease: MobileAuthTransitionLease = { id: Symbol("mobile-auth") };
    activeMobileAuthTransitionLease = lease;
    try {
      return await operation(lease);
    } finally {
      if (activeMobileAuthTransitionLease === lease) {
        activeMobileAuthTransitionLease = null;
      }
    }
  };
  const result = mobileAuthTransitionTail.then(run, run);
  mobileAuthTransitionTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function enqueueSessionStoreMutation<T>(
  operation: () => Promise<T> | T,
): Promise<T> {
  const result = sessionStoreMutationTail.then(operation, operation);
  sessionStoreMutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function parseMobileSession(storedValue: string | null): MobileSession | null {
  if (!storedValue) return null;
  try {
    const parsed = JSON.parse(storedValue);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as MobileSession)
      : null;
  } catch {
    return null;
  }
}

/** Announce a session write/clear so reactive consumers (e.g. the header) re-read. */
export function notifyMobileSessionChange(): void {
  for (const listener of [...mobileSessionChangeListeners]) {
    listener();
  }
}

/**
 * Subscribe to session changes; returns an unsubscribe fn. On web it also reacts
 * to cross-tab `storage` events so sign-in/out in one tab updates the others.
 */
export function subscribeMobileSessionChange(
  listener: MobileSessionChangeListener,
): () => void {
  mobileSessionChangeListeners.add(listener);

  let onStorage: ((event: StorageEvent) => void) | undefined;
  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    onStorage = (event) => {
      if (event.key === null || event.key === mobileSessionStorageKey) {
        listener();
      }
    };
    window.addEventListener("storage", onStorage);
  }

  return () => {
    mobileSessionChangeListeners.delete(listener);
    if (onStorage && typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

type WebStorageLike = {
  getItem?: (key: string) => string | null;
  removeItem: (key: string) => void;
  setItem?: (key: string, value: string) => void;
};

export function createSecureSessionStore(
  secureStore: SecureStoreLike,
): MobileSessionStore {
  return {
    clearSessionIfAccessTokenMatches(expectedAccessToken) {
      return enqueueSessionStoreMutation(async () => {
        const current = parseMobileSession(
          await secureStore.getItemAsync(mobileSessionStorageKey),
        );
        if (current?.access_token !== expectedAccessToken) {
          return false;
        }
        await secureStore.deleteItemAsync(mobileSessionStorageKey);
        notifyMobileSessionChange();
        return true;
      });
    },
    async getSession() {
      const storedValue = await secureStore.getItemAsync(
        mobileSessionStorageKey,
      );
      const parsed = parseMobileSession(storedValue);
      if (parsed || !storedValue) return parsed;

      // Corrupt-value cleanup is a mutation too. Re-read under the process-wide
      // queue so a late parser cannot delete a valid session written meanwhile.
      await enqueueSessionStoreMutation(async () => {
        const currentValue = await secureStore.getItemAsync(
          mobileSessionStorageKey,
        );
        if (currentValue === storedValue && !parseMobileSession(currentValue)) {
          await secureStore.deleteItemAsync(mobileSessionStorageKey);
          notifyMobileSessionChange();
        }
      });
      return null;
    },
    setSession(session) {
      return enqueueSessionStoreMutation(async () => {
        await secureStore.setItemAsync(
          mobileSessionStorageKey,
          JSON.stringify(session),
        );
        notifyMobileSessionChange();
      });
    },
    setSessionIfEmpty(session) {
      return enqueueSessionStoreMutation(async () => {
        const current = parseMobileSession(
          await secureStore.getItemAsync(mobileSessionStorageKey),
        );
        if (current) {
          return false;
        }
        await secureStore.setItemAsync(
          mobileSessionStorageKey,
          JSON.stringify(session),
        );
        notifyMobileSessionChange();
        return true;
      });
    },
    clearSession() {
      return enqueueSessionStoreMutation(async () => {
        await secureStore.deleteItemAsync(mobileSessionStorageKey);
        notifyMobileSessionChange();
      });
    },
    updateSessionIfAccessTokenMatches(expectedAccessToken, updates) {
      return enqueueSessionStoreMutation(async () => {
        const current = parseMobileSession(
          await secureStore.getItemAsync(mobileSessionStorageKey),
        );
        if (current?.access_token !== expectedAccessToken) {
          return false;
        }
        await secureStore.setItemAsync(
          mobileSessionStorageKey,
          JSON.stringify({ ...current, ...updates }),
        );
        notifyMobileSessionChange();
        return true;
      });
    },
  };
}

/**
 * Wrap the keychain in the #1870 biometric gate, but only when the member has
 * actually asked for it.
 *
 * Imported dynamically for two reasons. It breaks the import cycle —
 * `biometricSessionStore` needs `mobileSessionStorageKey` from this file — and
 * it keeps the gate off the module graph entirely for anyone who never enables
 * it. Any failure resolving the gate returns null so the session store falls
 * back to today's exact ungated behaviour: a broken gate must never be able to
 * break session storage itself.
 */
async function resolveBiometricGate(
  secureStore: SecureStoreLike,
): Promise<SecureStoreLike | null> {
  try {
    const [gatedStore, unlock] = await Promise.all([
      import("./biometricSessionStore"),
      import("./biometricUnlock"),
    ]);

    if (!unlock.isBiometricUnlockAvailable(secureStore)) {
      return null;
    }
    if (!(await unlock.readBiometricUnlockPreference(secureStore))) {
      return null;
    }

    return gatedStore.createBiometricGatedSecureStore(secureStore, {
      prompt: unlock.resolveBiometricUnlockPrompt(),
    });
  } catch {
    return null;
  }
}

export async function createExpoSecureSessionStore(): Promise<MobileSessionStore> {
  const secureStore = await import("expo-secure-store");

  if (
    typeof secureStore.getItemAsync !== "function" ||
    typeof secureStore.setItemAsync !== "function" ||
    typeof secureStore.deleteItemAsync !== "function"
  ) {
    throw new Error("Expo SecureStore is not available in this runtime.");
  }

  if (typeof secureStore.isAvailableAsync === "function") {
    const isAvailable = await secureStore.isAvailableAsync();

    if (!isAvailable) {
      throw new Error("Expo SecureStore is not available in this runtime.");
    }
  }

  const gated = await resolveBiometricGate(secureStore);
  return createSecureSessionStore(gated ?? secureStore);
}

export function createWebSessionStore(
  storage: WebStorageLike | undefined = typeof window !== "undefined"
    ? window.localStorage
    : undefined,
): MobileSessionStore | null {
  if (!storage || !storage.getItem || !storage.setItem) {
    return null;
  }

  return {
    clearSession() {
      return enqueueSessionStoreMutation(() => {
        storage.removeItem(mobileSessionStorageKey);
        notifyMobileSessionChange();
      });
    },
    clearSessionIfAccessTokenMatches(expectedAccessToken) {
      return enqueueSessionStoreMutation(() => {
        const current = parseMobileSession(
          storage.getItem?.(mobileSessionStorageKey) ?? null,
        );
        if (current?.access_token !== expectedAccessToken) {
          return false;
        }
        storage.removeItem(mobileSessionStorageKey);
        notifyMobileSessionChange();
        return true;
      });
    },
    async getSession() {
      const storedValue = storage.getItem?.(mobileSessionStorageKey);
      const parsed = parseMobileSession(storedValue ?? null);
      if (parsed || !storedValue) return parsed;

      await enqueueSessionStoreMutation(() => {
        const currentValue = storage.getItem?.(mobileSessionStorageKey) ?? null;
        if (currentValue === storedValue && !parseMobileSession(currentValue)) {
          storage.removeItem(mobileSessionStorageKey);
          notifyMobileSessionChange();
        }
      });
      return null;
    },
    setSession(session) {
      return enqueueSessionStoreMutation(() => {
        storage.setItem?.(mobileSessionStorageKey, JSON.stringify(session));
        notifyMobileSessionChange();
      });
    },
    setSessionIfEmpty(session) {
      return enqueueSessionStoreMutation(() => {
        const storedValue = storage.getItem?.(mobileSessionStorageKey);
        if (storedValue) {
          try {
            const current = JSON.parse(storedValue) as MobileSession;
            if (
              current &&
              typeof current === "object" &&
              !Array.isArray(current) &&
              current.access_token
            ) {
              return false;
            }
          } catch {
            storage.removeItem(mobileSessionStorageKey);
          }
        }
        storage.setItem?.(mobileSessionStorageKey, JSON.stringify(session));
        notifyMobileSessionChange();
        return true;
      });
    },
    updateSessionIfAccessTokenMatches(expectedAccessToken, updates) {
      return enqueueSessionStoreMutation(() => {
        const current = parseMobileSession(
          storage.getItem?.(mobileSessionStorageKey) ?? null,
        );
        if (current?.access_token !== expectedAccessToken) {
          return false;
        }
        storage.setItem?.(
          mobileSessionStorageKey,
          JSON.stringify({ ...current, ...updates }),
        );
        notifyMobileSessionChange();
        return true;
      });
    },
  };
}

export async function createAvailableSessionStore(): Promise<MobileSessionStore | null> {
  const webStore = createWebSessionStore();

  if (typeof window !== "undefined" && webStore) {
    return webStore;
  }

  try {
    return await createExpoSecureSessionStore();
  } catch {
    return webStore;
  }
}

/**
 * Build a client-side demo sign-in session for the phone-OTP flow.
 *
 * The phone screen verifies a fixed demo code (there is no Firebase phone backend yet), so
 * there is no server-issued token to persist. This stamps a session with a truthy
 * `access_token` so `useAuthGuardSession` flips to signed-in — mirroring the dev raw-token
 * session used by the OAuth callback. Replace with the real Firebase token exchange once the
 * phone-auth backend lands.
 */
export function buildDemoMobileSession(
  overrides: MobileSession = {},
): MobileSession {
  return {
    access_token: DEMO_MOBILE_SESSION_TOKEN,
    auth_flow: "phone",
    is_new_user: false,
    provider: "firebase",
    ...overrides,
  } satisfies MobileSession;
}

/**
 * Persist a session to whichever store the runtime supports (web localStorage / native secure
 * store). `setSession` fires `notifyMobileSessionChange()`, so reactive consumers — the auth
 * guard and the header — re-read and re-render without a navigator remount.
 */
export async function persistMobileSession(
  session: MobileSession,
  transitionLease?: MobileAuthTransitionLease,
): Promise<void> {
  const persist = async () => {
    const store = await createAvailableSessionStore();
    await store?.setSession(session);
  };

  if (transitionLease) {
    if (transitionLease !== activeMobileAuthTransitionLease) {
      throw new Error("The mobile auth transition lease is no longer active.");
    }
    await persist();
    return;
  }

  await runMobileAuthTransition(persist);
}

/**
 * Persist a callback/ambient login only when no newer session already owns the
 * device. The conditional write runs inside the same global mutation queue as
 * normal login/logout, closing the late-callback A-overwrites-B race.
 */
export async function persistMobileSessionIfEmpty(
  session: MobileSession,
  transitionLease?: MobileAuthTransitionLease,
): Promise<boolean> {
  const persist = async () => {
    const store = await createAvailableSessionStore();
    if (!store) {
      return false;
    }
    if (store.setSessionIfEmpty) {
      return await store.setSessionIfEmpty(session);
    }

    // Compatibility fallback for injected legacy stores. Callers still hold
    // the auth-transition lease, so process-local writers cannot interleave.
    if (await store.getSession()) {
      return false;
    }
    await store.setSession(session);
    return true;
  };

  if (transitionLease) {
    if (transitionLease !== activeMobileAuthTransitionLease) {
      throw new Error("The mobile auth transition lease is no longer active.");
    }
    return persist();
  }

  return runMobileAuthTransition(persist);
}

async function runTeardownWithRetry(
  operation: () => Promise<void> | void,
): Promise<unknown | null> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await operation();
      return null;
    } catch (error) {
      lastError = error;
    }
  }
  return lastError;
}

async function runConditionalTeardownWithRetry(
  operation: () => Promise<boolean> | boolean,
): Promise<{ error: unknown | null; matched: boolean }> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const matched = await operation();
      return !matched && lastError
        ? { error: lastError, matched: false }
        : { error: null, matched };
    } catch (error) {
      lastError = error;
    }
  }
  return { error: lastError, matched: false };
}

type ClearMobileAppSessionOptions = {
  createSecureStore?: () => Promise<MobileSessionStore>;
  /** Limit automatic teardown to the credential that actually failed. */
  expectedAccessToken?: string;
  secureStore?: MobileSessionStore | null;
  webStore?: MobileSessionStore | null;
};

let mobileSessionTeardownInFlight: {
  key: string | null;
  promise: Promise<boolean>;
} | null = null;

/**
 * Coalesce every logout/401 teardown onto one native cleanup operation.
 * Google Sign-In and RNFB are process-wide SDKs; invoking their sign-out paths
 * concurrently can race the same native state that this incident hardens.
 */
export function clearMobileAppSession(
  options: ClearMobileAppSessionOptions = {},
): Promise<boolean> {
  if (options.expectedAccessToken === undefined) {
    // Synchronous on user intent: a hung provider attempt cannot commit while
    // this logout waits for the serialized teardown lease.
    beginMobileAuthIntent();
  }
  if (mobileSessionTeardownInFlight) {
    if (
      mobileSessionTeardownInFlight.key ===
      (options.expectedAccessToken ?? null)
    ) {
      return mobileSessionTeardownInFlight.promise;
    }

    // Different credentials must never share teardown authority. Serialize the
    // next transition even when the previous one fails, then re-check ownership.
    return mobileSessionTeardownInFlight.promise.then(
      () => clearMobileAppSession(options),
      () => clearMobileAppSession(options),
    );
  }

  const teardown = runMobileAuthTransition(() =>
    // Reserve the singleton provider queue before session deletion can notify
    // and mount a fresh login screen. The validated lease lets Firebase and
    // LINE cleanup run inside this reservation without recursively deadlocking.
    runAuthProviderLifecycle((providerLease) =>
      clearMobileAppSessionOnce(options, providerLease),
    ),
  );
  const trackedTeardown = teardown.finally(() => {
    if (mobileSessionTeardownInFlight?.promise === trackedTeardown) {
      mobileSessionTeardownInFlight = null;
    }
  });
  mobileSessionTeardownInFlight = {
    key: options.expectedAccessToken ?? null,
    promise: trackedTeardown,
  };
  return trackedTeardown;
}

/**
 * Android only. Reads the raw session item, never through the biometric gate
 * (the gated half is the refresh token under its own key), so a logout after
 * a cancelled unlock cannot raise a prompt.
 */
async function readSolanaWalletTeardownUserId(): Promise<string | null> {
  if (Platform.OS !== "android") return null;
  try {
    const secureStore = await import("expo-secure-store");
    const id = parseMobileSession(
      await secureStore.getItemAsync(mobileSessionStorageKey),
    )?._id;
    return typeof id === "string" && id.trim() ? id.trim() : null;
  } catch {
    // No readable id means no key to scope the delete to; the session clear
    // below reports its own SecureStore failure.
    return null;
  }
}

async function clearMobileAppSessionOnce(
  options: ClearMobileAppSessionOptions,
  providerLease: AuthProviderLifecycleLease,
): Promise<boolean> {
  const stores: MobileSessionStore[] = [];
  const sessionStoreErrors: unknown[] = [];
  const auxiliaryTeardownErrors: unknown[] = [];
  const expectedAccessToken = options.expectedAccessToken;
  const isCredentialScoped = expectedAccessToken !== undefined;
  const revokePendingHandoff = async (): Promise<unknown | null> => {
    if (Platform.OS === "web") {
      return null;
    }
    return runTeardownWithRetry(async () => {
      const { clearPendingMobileAuthHandoff } =
        await import("@mobile/auth/nativeSocialBrowserHandoff");
      await clearPendingMobileAuthHandoff();
    });
  };

  // Explicit logout revokes deferred browser-login authority before deleting
  // the session or touching any provider SDK. If SecureStore cannot revoke it,
  // keep the current session intact and report a hard teardown failure.
  if (!isCredentialScoped) {
    const handoffError = await revokePendingHandoff();
    if (handoffError) {
      throw new MobileSessionTeardownError([handoffError], false);
    }
  }

  if (options.secureStore !== undefined) {
    if (options.secureStore) {
      stores.push(options.secureStore);
    }
  } else if (Platform.OS !== "web" || options.createSecureStore) {
    try {
      stores.push(
        await (options.createSecureStore ?? createExpoSecureSessionStore)(),
      );
    } catch (error) {
      // Failing to acquire SecureStore is indistinguishable from failing to
      // delete its token. Explicit logout still attempts provider cleanup;
      // token-scoped cleanup stops before touching possibly newer SDK state.
      sessionStoreErrors.push(error);
    }
  }

  if (options.webStore !== undefined) {
    if (options.webStore) {
      stores.push(options.webStore);
    }
  } else {
    const webStore = createWebSessionStore();
    if (webStore) {
      stores.push(webStore);
    }
  }

  if (
    isCredentialScoped &&
    stores.length === 0 &&
    sessionStoreErrors.length === 0
  ) {
    sessionStoreErrors.push(
      new Error("No session store is available for conditional teardown."),
    );
  }

  // Before the session is deleted: SecureStore cannot list keys, so the Solana
  // MWA auth_token cleanup below needs the account id (contract v0 §10.6 c).
  const solanaWalletUserId = await readSolanaWalletTeardownUserId();

  let matchedEveryStore = stores.length > 0;
  let matchedAnyStore = false;
  await Promise.all(
    stores.map(async (store) => {
      if (isCredentialScoped) {
        const clearIfMatching = store.clearSessionIfAccessTokenMatches;
        if (!clearIfMatching) {
          matchedEveryStore = false;
          sessionStoreErrors.push(
            new Error(
              "The session store does not support conditional teardown.",
            ),
          );
          return;
        }
        const result = await runConditionalTeardownWithRetry(() =>
          clearIfMatching(expectedAccessToken),
        );
        if (result.error) {
          matchedEveryStore = false;
          sessionStoreErrors.push(result.error);
          return;
        }
        matchedAnyStore ||= result.matched;
        matchedEveryStore &&= result.matched;
        return;
      }

      const error = await runTeardownWithRetry(() => store.clearSession());
      if (error) {
        sessionStoreErrors.push(error);
      }
    }),
  );

  if (isCredentialScoped) {
    if (sessionStoreErrors.length > 0) {
      throw new MobileSessionTeardownError(sessionStoreErrors, false);
    }

    // A mismatch means a newer credential owns at least one authoritative
    // store. The stale request has no permission to touch process-wide
    // Firebase, LINE, or GoGoTrack state.
    if (!matchedAnyStore || !matchedEveryStore) {
      return false;
    }

    beginMobileAuthIntent();

    // Ownership was proven by the token-scoped CAS. Revoke a deferred login
    // before any potentially slow native provider cleanup begins.
    const handoffError = await revokePendingHandoff();
    if (handoffError) {
      auxiliaryTeardownErrors.push(handoffError);
    }
  }

  // SECURITY (prod-readiness F5): also tear down the Firebase client credential.
  // Both logout paths funnel through here, so this is the DRY place to ensure a
  // logged-out session leaves no lingering (auto-refreshing) Firebase ID token
  // that could silently re-authenticate the previous account during a later
  // explicit login/link flow. Lazily imported so non-auth callers don't pull
  // the Firebase SDK; persistent failures are returned as an incomplete-
  // teardown error after all cleanup attempts run.
  const firebaseError = await runTeardownWithRetry(async () => {
    const { signOutFirebaseClient } =
      await loadFirebaseClient();
    await signOutFirebaseClient(providerLease);
  });
  if (firebaseError) {
    auxiliaryTeardownErrors.push(firebaseError);
  }
  try {
    const { clearFirebaseIdTokenCache } =
      await import("@mobile/auth/firebaseIdTokenCache");
    clearFirebaseIdTokenCache();
  } catch (error) {
    // Cache clearing is part of provider teardown so an explicit login/link flow
    // cannot reuse a pre-logout Firebase proof token.
    auxiliaryTeardownErrors.push(error);
  }

  // SECURITY (prod-readiness F5b): also disable the native GoGoTrack background
  // monitor. The monitor keeps the pre-logout JWT in SharedPreferences and would
  // otherwise keep polling /gototrack/detect (returning cashback matches for the
  // *previous* account) after the user signs out. Every logout path — the
  // profile hub, the profile-menu link, the account-menu link — funnels through
  // this function, so gating the monitor teardown here means callers cannot
  // forget to disable it. Lazy-imported so non-auth callers do not pull the
  // native detector module.
  const monitorError = await runTeardownWithRetry(async () => {
    const [{ gototrackDetector }, { syncBackgroundPromptMonitorConfig }] =
      await Promise.all([
        import("@mobile/gototrack/detectorInstance"),
        import("@mobile/gototrack/syncBackgroundPromptMonitorConfig"),
      ]);
    // Explicit empty allowlist: logout is the fail-closed path that clears it.
    await syncBackgroundPromptMonitorConfig(gototrackDetector, false, []);
  });
  if (monitorError) {
    auxiliaryTeardownErrors.push(monitorError);
  }

  // Also forget the LINE/LIFF client identity. LIFF keeps its own token in
  // localStorage, independent of our session store, so without this
  // liff.isLoggedIn() stays true after logout and the next LINE tap silently
  // re-authenticates the SAME account — making it impossible to switch accounts.
  // Lazy-imported and retried, matching the Firebase/GoGoTrack blocks above.
  const lineError = await runTeardownWithRetry(async () => {
    const { clearLineAuthState } = await import("@mobile/auth/lineLogin");
    await clearLineAuthState(providerLease);
  });
  if (lineError) {
    auxiliaryTeardownErrors.push(lineError);
  }

  // Delete both Solana MWA auth_token keys of the signed-in user (Android
  // only), on explicit logout and the owned 401 path alike.
  if (solanaWalletUserId) {
    const solanaWalletError = await runTeardownWithRetry(async () => {
      const { clearMobileWalletAuthTokens } =
        await import("@mobile/solana/mobileWallet.tokenStore");
      await clearMobileWalletAuthTokens(solanaWalletUserId);
    });
    if (solanaWalletError) {
      auxiliaryTeardownErrors.push(solanaWalletError);
    }
  }

  // Keep the generic user-facing message while AggregateError preserves the
  // underlying, sanitized SDK/storage causes for handled-error diagnostics.
  if (sessionStoreErrors.length > 0 || auxiliaryTeardownErrors.length > 0) {
    throw new MobileSessionTeardownError(
      [...sessionStoreErrors, ...auxiliaryTeardownErrors],
      sessionStoreErrors.length === 0,
    );
  }

  return true;
}
