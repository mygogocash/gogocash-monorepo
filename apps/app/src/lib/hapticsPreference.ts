import { useEffect, useSyncExternalStore } from "react";

import { resolveDeviceStore, type DeviceStore } from "@mobile/storage/deviceStore";

/**
 * The Haptics switch in Account Settings › General: on by default, per device.
 *
 * `lib/haptics` checks `isHapticsEnabled()` synchronously before every
 * haptic, so the value lives in memory. `hydrateHapticsPreference()` reads the
 * stored choice once at start (app/_layout.tsx); until that read lands the
 * default holds, so a member who turned haptics off can at most feel a haptic
 * fired in the first moments of a cold start.
 *
 * Per device, not per account: it describes how this phone should behave, as
 * the theme does. Same safe-storage shape as navigation/homeServicePreference:
 * the shared device store (web localStorage, native AsyncStorage), an
 * injectable store for the node suite, every access wrapped in try/catch, and
 * a change made this session that outranks a read still in flight.
 */
export const HAPTICS_PREFERENCE_STORAGE_NAME = "gogocash.haptics.v1";

let storeOverride: DeviceStore | null = null;
let enabled = true;
let changedThisSession = false;
let hydration: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** "on" / "off" as stored, or null for anything missing or unrecognised (the default holds). */
export function parseStoredHapticsPreference(
  raw: string | null | undefined,
): boolean | null {
  if (raw === "on") return true;
  if (raw === "off") return false;
  return null;
}

/** Whether haptics may fire right now. Synchronous: read before every haptic. */
export function isHapticsEnabled(): boolean {
  return enabled;
}

/** Read the stored choice once. Safe to call repeatedly; never throws. */
export function hydrateHapticsPreference(): Promise<void> {
  if (!hydration) {
    hydration = (async () => {
      let stored: boolean | null = null;
      try {
        const store = await resolveDeviceStore(storeOverride);
        stored = parseStoredHapticsPreference(
          await store?.getItem(HAPTICS_PREFERENCE_STORAGE_NAME),
        );
      } catch {
        // Private browsing / blocked storage: the default holds.
      }
      if (stored === null || changedThisSession || stored === enabled) return;
      enabled = stored;
      notify();
    })();
  }
  return hydration;
}

/** Turn haptics on or off: applied at once, persisted best-effort. */
export async function setHapticsEnabled(next: boolean): Promise<void> {
  changedThisSession = true;
  if (enabled !== next) {
    enabled = next;
    notify();
  }
  try {
    const store = await resolveDeviceStore(storeOverride);
    await store?.setItem(HAPTICS_PREFERENCE_STORAGE_NAME, next ? "on" : "off");
  } catch {
    // Non-fatal: the choice holds for this session only.
  }
}

/** The switch's value, shared by every mounted screen. */
export function useHapticsEnabled(): boolean {
  useEffect(() => {
    void hydrateHapticsPreference();
  }, []);
  return useSyncExternalStore(subscribe, isHapticsEnabled, isHapticsEnabled);
}

export function setHapticsPreferenceStoreForTests(store: DeviceStore | null): void {
  storeOverride = store;
}

/** Forget the in-memory state, as a cold start would (the store is kept). */
export function resetHapticsPreferenceForTests(): void {
  enabled = true;
  changedThisSession = false;
  hydration = null;
  notify();
}
