import { Platform } from "react-native";

import {
  buildThemePreferenceCookie,
  readThemePreferenceFromDocumentCookie,
  THEME_PREFERENCE_COOKIE_NAME,
} from "@gogocash/brand-shell";

import {
  parseThemePreference,
  type ThemePreference,
} from "@mobile/theme/themePreference";

export const THEME_PREFERENCE_STORAGE_KEY = "gogocash.theme.preference";

function readCookiePreference(): ThemePreference | null {
  try {
    if (typeof document === "undefined") {
      return null;
    }
    return readThemePreferenceFromDocumentCookie(document.cookie);
  } catch {
    return null;
  }
}

function writeCookiePreference(preference: ThemePreference): void {
  try {
    if (typeof document === "undefined") {
      return;
    }
    const hostname =
      typeof window !== "undefined" ? window.location.hostname : undefined;
    const secure =
      typeof window !== "undefined"
        ? window.location.protocol === "https:"
        : true;
    document.cookie = buildThemePreferenceCookie(preference, {
      hostname,
      secure,
    });
  } catch {
    // Non-fatal: localStorage still holds the preference on this origin.
  }
}

export function readStoredThemePreferenceSync(): ThemePreference | null {
  try {
    if (Platform.OS === "web") {
      const fromCookie = readCookiePreference();
      if (fromCookie) {
        return fromCookie;
      }
      const raw =
        globalThis.localStorage?.getItem(THEME_PREFERENCE_STORAGE_KEY) ?? null;
      return raw ? parseThemePreference(raw) : null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function readStoredThemePreference(): Promise<ThemePreference | null> {
  try {
    if (Platform.OS === "web") {
      return readStoredThemePreferenceSync();
    }
    const secureStore = await import("expo-secure-store");
    const raw =
      (await secureStore.getItemAsync?.(THEME_PREFERENCE_STORAGE_KEY)) ?? null;
    return raw ? parseThemePreference(raw) : null;
  } catch {
    return null;
  }
}

export async function writeStoredThemePreference(
  preference: ThemePreference,
): Promise<void> {
  try {
    if (Platform.OS === "web") {
      globalThis.localStorage?.setItem(THEME_PREFERENCE_STORAGE_KEY, preference);
      writeCookiePreference(preference);
      return;
    }
    const secureStore = await import("expo-secure-store");
    await secureStore.setItemAsync?.(THEME_PREFERENCE_STORAGE_KEY, preference);
  } catch {
    // Non-fatal: preference won't persist beyond this session.
  }
}

export { THEME_PREFERENCE_COOKIE_NAME };
