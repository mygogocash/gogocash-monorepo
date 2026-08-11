/**
 * Where the operator's theme choice is remembered.
 *
 * THIS IS NOT `adminSessionStore`, AND THE DIFFERENCE IS DELIBERATE.
 *
 * `resolveAdminSessionStore` THROWS on web, because the admin refresh token is
 * seven days of authority over customer money and must never reach localStorage.
 * A theme preference is a display convenience. So this store:
 *
 *   - HAS a web branch (localStorage), where the session store has none;
 *   - fails SILENTLY, where the session store fails loudly.
 *
 * Sharing code between the two would be the wrong kind of DRY: it would put one
 * failure policy in front of two very different risks. If you are here to "make
 * the theme store consistent with the session store", read that paragraph again.
 *
 * IT ALSO MUST NOT USE THE BRAND THEME COOKIE. `buildThemePreferenceCookie` in
 * `@gogocash/brand-shell` appends `Domain=.gogocash.co` for any `*.gogocash.co`
 * host — which `admin-staging.gogocash.co` matches. An operator switching the
 * admin panel to dark would flip the CUSTOMER app. localStorage is scoped to the
 * admin origin, which is what we want.
 */

import {
  DEFAULT_THEME_PREFERENCE,
  parseThemePreference,
  type ThemePreference,
} from "./resolveTheme";

export const THEME_PREFERENCE_KEY = "gogocash.admin.theme.preference";

export type ThemePreferenceStore = {
  /** Native + web. Resolves `null` when nothing has been stored. */
  read(): Promise<ThemePreference | null>;
  /**
   * Web only; `null` on native.
   *
   * localStorage is synchronous, so the web build can seed its first render from
   * the stored value and never flash the wrong theme. Native has no synchronous
   * store, and starting from the OS scheme is the correct default there anyway.
   */
  readSync(): ThemePreference | null;
  write(preference: ThemePreference): Promise<void>;
};

type SecureStoreLike = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
};

export type ThemeStoreDeps = {
  platformOS: string;
  /** Matches `ResolveStoreDeps` in adminSessionStore so tests inject the same way. */
  loadSecureStore: () => Promise<SecureStoreLike>;
  /** Injected for tests; defaults to the real one at the call site. */
  getLocalStorage?: () => Pick<Storage, "getItem" | "setItem"> | null;
};

function defaultLocalStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    // React Native defines `window`, so this is guarded on the API, not the
    // global — the same trap adminSessionStore documents.
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function createThemePreferenceStore(
  deps: ThemeStoreDeps,
): ThemePreferenceStore {
  const isWeb = deps.platformOS === "web";
  const getLocalStorage = deps.getLocalStorage ?? defaultLocalStorage;

  function readWebSync(): ThemePreference | null {
    const storage = getLocalStorage();
    if (!storage) return null;
    try {
      const raw = storage.getItem(THEME_PREFERENCE_KEY);
      // parseThemePreference maps an unknown value to the default, so an absent
      // key and a corrupt key are distinguished here rather than downstream.
      return raw === null ? null : parseThemePreference(raw);
    } catch {
      return null;
    }
  }

  return {
    readSync(): ThemePreference | null {
      return isWeb ? readWebSync() : null;
    },

    async read(): Promise<ThemePreference | null> {
      if (isWeb) return readWebSync();
      try {
        const secureStore = await deps.loadSecureStore();
        const raw = await secureStore.getItemAsync(THEME_PREFERENCE_KEY);
        return raw === null ? null : parseThemePreference(raw);
      } catch {
        // Silent by design. A theme that failed to load is a cosmetic
        // inconvenience; the caller falls back to the OS scheme.
        return null;
      }
    },

    async write(preference: ThemePreference): Promise<void> {
      const value = parseThemePreference(preference);
      if (isWeb) {
        const storage = getLocalStorage();
        if (!storage) return;
        try {
          storage.setItem(THEME_PREFERENCE_KEY, value);
        } catch {
          // Private-mode Safari throws on setItem when the quota is full.
        }
        return;
      }
      try {
        const secureStore = await deps.loadSecureStore();
        await secureStore.setItemAsync(THEME_PREFERENCE_KEY, value);
      } catch {
        // Silent by design — see read().
      }
    },
  };
}

export { DEFAULT_THEME_PREFERENCE };
