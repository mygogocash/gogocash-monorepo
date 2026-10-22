import { useEffect, useSyncExternalStore } from "react";

import {
  resolveDeviceStore,
  type DeviceStore,
} from "@mobile/storage/deviceStore";

import type { WidgetSettings, WidgetStyle } from "./walletWidgetTypes";

/**
 * The member's home-screen widget preferences: style and "Hide amounts".
 *
 * Device-wide on purpose, not per account. The design reads "Settings apply to
 * every GoGoCash widget on this phone": the choice is about what this phone's
 * home screen shows to whoever is looking at it, so it outlives a sign-out and
 * applies to whoever signs in next. Nothing is synced to the server.
 *
 * Same safe-storage shape as `navigation/homeServicePreference.ts`: an
 * injectable store (the suite runs on node), every access wrapped in
 * try/catch, and an in-memory value that wins for the rest of the session when
 * the store cannot be written. The Customize screen (`/widget`,
 * `WidgetCustomizeScreen`) changes them; the writer reads them through
 * `useWidgetSettings`.
 */
const STORAGE_KEY = "gogocash.homeWidget.settings.v1";

const WIDGET_STYLES: readonly WidgetStyle[] = ["green", "light", "dark", "auto"];

export const DEFAULT_WIDGET_SETTINGS: WidgetSettings = {
  style: "green",
  hideAmounts: false,
};

let storeOverride: DeviceStore | null = null;
let settings: WidgetSettings = DEFAULT_WIDGET_SETTINGS;
let hydration: Promise<void> | null = null;
let hydrated = false;
/** A change made this session outranks whatever the store still holds. */
let changedThisSession = false;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

export function setWidgetSettingsStoreForTests(store: DeviceStore | null): void {
  storeOverride = store;
}

/** Forget the in-memory state, as a cold start would (the store is kept). */
export function resetWidgetSettingsForTests(): void {
  settings = DEFAULT_WIDGET_SETTINGS;
  hydration = null;
  hydrated = false;
  changedThisSession = false;
  notify();
}

/**
 * Stored JSON to settings. Anything missing, corrupt or unknown falls back to
 * the default field by field, so one bad value never resets the other.
 */
export function parseStoredWidgetSettings(
  raw: string | null | undefined,
): WidgetSettings {
  if (typeof raw !== "string" || !raw) return DEFAULT_WIDGET_SETTINGS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return DEFAULT_WIDGET_SETTINGS;
    }
    const record = parsed as Record<string, unknown>;
    const style = WIDGET_STYLES.includes(record.style as WidgetStyle)
      ? (record.style as WidgetStyle)
      : DEFAULT_WIDGET_SETTINGS.style;
    const hideAmounts =
      typeof record.hideAmounts === "boolean"
        ? record.hideAmounts
        : DEFAULT_WIDGET_SETTINGS.hideAmounts;
    return { style, hideAmounts };
  } catch {
    return DEFAULT_WIDGET_SETTINGS;
  }
}

/** Read the stored settings once per process. Safe to call repeatedly. */
export function loadWidgetSettings(): Promise<void> {
  if (!hydration) {
    hydration = (async () => {
      let stored = DEFAULT_WIDGET_SETTINGS;
      try {
        const store = await resolveDeviceStore(storeOverride);
        stored = parseStoredWidgetSettings(await store?.getItem(STORAGE_KEY));
      } catch {
        // Private browsing / blocked site data: the defaults hold.
      }
      if (!changedThisSession) settings = stored;
      hydrated = true;
      notify();
    })();
  }
  return hydration;
}

export function getWidgetSettings(): WidgetSettings {
  return settings;
}

/** Apply a change at once and persist it best-effort. */
export async function saveWidgetSettings(
  next: Partial<WidgetSettings>,
): Promise<void> {
  settings = parseStoredWidgetSettings(JSON.stringify({ ...settings, ...next }));
  changedThisSession = true;
  notify();
  try {
    const store = await resolveDeviceStore(storeOverride);
    await store?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Non-fatal: the choice holds for this session only.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * `{ ready, settings }`. `ready` is false until the stored choice has been
 * read, so the writer does not push the default style and then swap to the
 * member's choice a moment later (each push reloads the widget).
 */
export function useWidgetSettings(): {
  readonly ready: boolean;
  readonly settings: WidgetSettings;
} {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  useEffect(() => {
    void loadWidgetSettings();
  }, []);
  return { ready: hydrated, settings };
}
