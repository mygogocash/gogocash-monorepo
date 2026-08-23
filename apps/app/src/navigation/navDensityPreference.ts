import { Platform } from "react-native";

import {
  parseUserMobileNavDensity,
  type UserMobileNavDensity,
} from "@gogocash/contracts";

export const NAV_DENSITY_STORAGE_KEY = "gogocash.nav.density";
export const DEFAULT_NAV_DENSITY_OVERRIDE: UserMobileNavDensity = "country";

export function parseStoredNavDensityOverride(
  value: unknown,
): UserMobileNavDensity {
  return parseUserMobileNavDensity(value) ?? DEFAULT_NAV_DENSITY_OVERRIDE;
}

function readWebStorage(): UserMobileNavDensity | null {
  try {
    if (typeof globalThis.localStorage === "undefined") {
      return null;
    }
    const raw = globalThis.localStorage.getItem(NAV_DENSITY_STORAGE_KEY);
    return raw ? parseStoredNavDensityOverride(raw) : null;
  } catch {
    return null;
  }
}

export function readStoredNavDensityOverrideSync(): UserMobileNavDensity | null {
  if (Platform.OS === "web") {
    return readWebStorage();
  }
  return null;
}

export async function readStoredNavDensityOverride(): Promise<UserMobileNavDensity | null> {
  try {
    if (Platform.OS === "web") {
      return readWebStorage();
    }
    const AsyncStorage = (
      await import("@react-native-async-storage/async-storage")
    ).default;
    const raw = await AsyncStorage.getItem(NAV_DENSITY_STORAGE_KEY);
    return raw ? parseStoredNavDensityOverride(raw) : null;
  } catch {
    return null;
  }
}

export async function writeStoredNavDensityOverride(
  override: UserMobileNavDensity,
): Promise<void> {
  try {
    const value = String(override);
    if (Platform.OS === "web") {
      globalThis.localStorage?.setItem(NAV_DENSITY_STORAGE_KEY, value);
      return;
    }
    const AsyncStorage = (
      await import("@react-native-async-storage/async-storage")
    ).default;
    await AsyncStorage.setItem(NAV_DENSITY_STORAGE_KEY, value);
  } catch {
    // Non-fatal: preference won't persist beyond this session.
  }
}
