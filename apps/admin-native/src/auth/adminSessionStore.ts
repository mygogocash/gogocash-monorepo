/**
 * Admin session storage for the Expo admin app.
 *
 * THE TRAP THIS FILE EXISTS TO AVOID
 *
 * `apps/app/src/auth/session.ts:createAvailableSessionStore` opens with
 * `if (typeof window !== "undefined" && webStore) return webStore`, and its
 * `catch` also falls back to `webStore`. React Native defines `window`. Reusing
 * it here would put the ADMIN refresh token — 7 days of session-minting
 * authority over every customer's money — into `localStorage`, readable by any
 * XSS and surviving reload.
 *
 * That is strictly worse than the admin panel we have today, and it trips the
 * migration plan's own stop condition: "if a JS-reachable admin token cannot be
 * avoided, stop the entire migration here."
 *
 * So: the native store is secure-store ONLY and THROWS on web. It never
 * degrades. The web target keeps the httpOnly-cookie model from
 * `apps/admin/src/lib/adminSession.ts` and does not use this file.
 *
 * Platform is decided by `Platform.OS === "web"`, never `typeof window`.
 */

/** Minimal surface of expo-secure-store, so tests inject a fake. */
export type SecureStoreLike = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

/**
 * Distinct from the customer app's `gogocash.mobile.session.v1`.
 *
 * On device the two apps have separate sandboxes, so this is belt-and-braces —
 * but in local dev both Expo apps can serve from the same localhost origin, and
 * a shared key would mean signing into admin silently replaces the customer
 * session with an admin token that the customer client would then send to
 * customer endpoints.
 */
export const ADMIN_SESSION_STORAGE_KEY = "gogocash.admin.session.v1";

/**
 * Deliberately five fields. Android's SecureStore degrades above ~2KB per
 * value, so this must not grow into the customer app's 16-field shape.
 */
export type AdminSession = {
  access_token: string;
  refresh_token: string;
  /** Epoch ms. Renewal happens before this, see RENEW_SKEW_MS. */
  access_expires_at: number;
  _id: string;
  role: string;
  /**
   * Server-reported. Absent on a session stored before the flag existed, and
   * absent MEANS NO — a client that never heard `true` does not write.
   */
  writes_enabled?: boolean;
};

export type AdminSessionStore = {
  read(): Promise<AdminSession | null>;
  write(session: AdminSession): Promise<void>;
  clear(): Promise<void>;
  /**
   * Clear only the session that produced an auth failure. An old refresh must
   * never delete a newer login that reached SecureStore while it was in flight.
   */
  clearIfAccessTokenMatches(expectedAccessToken: string): Promise<boolean>;
  /**
   * Compare-and-set on the access token. Two requests that 401 concurrently
   * must not both commit a rotation — the second would overwrite a newer
   * refresh token with one the server has already retired, signing the operator
   * out on their next call.
   */
  replaceIfAccessTokenMatches(
    expectedAccessToken: string,
    next: AdminSession,
  ): Promise<boolean>;
};

function parse(raw: string | null): AdminSession | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<AdminSession>;
    if (
      typeof value.access_token !== "string" ||
      typeof value.refresh_token !== "string" ||
      typeof value.access_expires_at !== "number"
    ) {
      return null;
    }
    return value as AdminSession;
  } catch {
    // A corrupt blob is not a session. Returning null routes to sign-in
    // instead of throwing somewhere the caller cannot recover.
    return null;
  }
}

/**
 * Serialises mutations so a concurrent read-modify-write cannot interleave.
 * Same discipline as the customer app's module-level queue.
 */
function createQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

export function createSecureAdminSessionStore(
  secureStore: SecureStoreLike,
  key: string = ADMIN_SESSION_STORAGE_KEY,
): AdminSessionStore {
  const enqueue = createQueue();

  const read = async (): Promise<AdminSession | null> =>
    parse(await secureStore.getItemAsync(key));

  return {
    read,
    async write(session) {
      await enqueue(async () => {
        await secureStore.setItemAsync(key, JSON.stringify(session));
      });
    },
    async clear() {
      await enqueue(async () => {
        await secureStore.deleteItemAsync(key);
      });
    },
    async clearIfAccessTokenMatches(expectedAccessToken) {
      return enqueue(async () => {
        const current = await read();
        if (!current || current.access_token !== expectedAccessToken) {
          return false;
        }
        await secureStore.deleteItemAsync(key);
        return true;
      });
    },
    async replaceIfAccessTokenMatches(expectedAccessToken, next) {
      return enqueue(async () => {
        const current = await read();
        if (!current || current.access_token !== expectedAccessToken) {
          return false;
        }
        await secureStore.setItemAsync(key, JSON.stringify(next));
        return true;
      });
    },
  };
}

/** Thrown rather than falling back, so a web bundle fails loudly. */
export class AdminSecureStoreUnavailableError extends Error {
  constructor(reason: string) {
    super(
      `Secure storage is unavailable (${reason}). The admin refresh token must ` +
        `never fall back to localStorage — the web target uses the httpOnly ` +
        `cookie session instead.`,
    );
    this.name = "AdminSecureStoreUnavailableError";
  }
}

export type ResolveStoreDeps = {
  platformOS: string;
  loadSecureStore: () => Promise<
    SecureStoreLike & {
      isAvailableAsync?: () => Promise<boolean>;
    }
  >;
};

/**
 * Resolve the native store, or throw. There is no web branch on purpose.
 */
export async function resolveAdminSessionStore(
  deps: ResolveStoreDeps,
): Promise<AdminSessionStore> {
  if (deps.platformOS === "web") {
    throw new AdminSecureStoreUnavailableError("running on web");
  }
  const secureStore = await deps.loadSecureStore();
  if (secureStore.isAvailableAsync) {
    const available = await secureStore.isAvailableAsync();
    if (!available) {
      throw new AdminSecureStoreUnavailableError("device reports unavailable");
    }
  }
  return createSecureAdminSessionStore(secureStore);
}
