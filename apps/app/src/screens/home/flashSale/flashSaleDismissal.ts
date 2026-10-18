import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * "×" on the Flash Sale bar hides it for THAT campaign until the campaign
 * ends (plan D10). A new campaign shows again. The choice lives on the device
 * (no account flag), survives a restart, and is forgotten once the campaign's
 * end has passed.
 *
 * Same safe-storage shape as `onboarding/onboardingSeen.ts`: an injectable
 * store (the suite runs on node), web `localStorage` first, AsyncStorage on
 * native, every access wrapped in try/catch, and a session latch so a store
 * that cannot be written still hides the bar for the rest of the session.
 * Only opaque campaign ids and end instants are stored — no titles or copy.
 */
export const FLASH_SALE_DISMISSAL_STORAGE_KEY = "gogocash.flashSale.dismissed.v1";

/** Bound on stored entries; only a handful of campaigns ever overlap. */
const MAX_ENTRIES = 20;

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type FlashSaleDismissalStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

type Entry = { readonly id: string; readonly until: number };

let storeOverride: FlashSaleDismissalStore | null = null;
/** campaign id → device ms until which it stays hidden (session latch). */
const dismissed = new Map<string, number>();
let hydration: Promise<void> | null = null;
let hydrated = false;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function setFlashSaleDismissalStoreForTests(store: FlashSaleDismissalStore | null): void {
  storeOverride = store;
}

/** Forget the in-memory state, as a cold start would (the store is kept). */
export function resetFlashSaleDismissalsForTests(): void {
  dismissed.clear();
  hydration = null;
  hydrated = false;
  notify();
}

function webStore(): FlashSaleDismissalStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<FlashSaleDismissalStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

function parseEntries(raw: string | null | undefined): Entry[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry): Entry[] => {
      if (entry === null || typeof entry !== "object") return [];
      const { id, until } = entry as Record<string, unknown>;
      return typeof id === "string" &&
        id.length > 0 &&
        id.length <= 128 &&
        typeof until === "number" &&
        Number.isFinite(until)
        ? [{ id, until }]
        : [];
    });
  } catch {
    return [];
  }
}

function liveEntries(nowMs: number): Entry[] {
  return [...dismissed.entries()]
    .filter(([, until]) => until > nowMs)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTRIES)
    .map(([id, until]) => ({ id, until }));
}

/**
 * Read the device store once and merge it under the session latch. Safe to
 * call repeatedly; an unreadable store reads as "nothing dismissed" (showing
 * a promo once more beats a Home that cannot render).
 */
export function hydrateFlashSaleDismissals(nowMs: number = Date.now()): Promise<void> {
  if (!hydration) {
    hydration = (async () => {
      try {
        const store = await resolveStore();
        for (const entry of parseEntries(await store?.getItem(FLASH_SALE_DISMISSAL_STORAGE_KEY))) {
          if (entry.until > nowMs && !dismissed.has(entry.id)) {
            dismissed.set(entry.id, entry.until);
          }
        }
      } catch {
        // Private browsing / blocked site data: nothing restored.
      } finally {
        hydrated = true;
        notify();
      }
    })();
  }
  return hydration;
}

/** Hide `campaignId` until `untilMs` (its end, device clock). */
export async function dismissFlashSaleCampaign(
  campaignId: string,
  untilMs: number,
  nowMs: number = Date.now(),
): Promise<void> {
  if (!campaignId || !Number.isFinite(untilMs)) return;
  dismissed.set(campaignId, untilMs);
  notify();
  try {
    const store = await resolveStore();
    await store?.setItem(FLASH_SALE_DISMISSAL_STORAGE_KEY, JSON.stringify(liveEntries(nowMs)));
  } catch {
    // Non-fatal: hidden for this session; the bar may return after a restart.
  }
}

export function isFlashSaleCampaignDismissed(campaignId: string, nowMs: number = Date.now()): boolean {
  const until = dismissed.get(campaignId);
  return until !== undefined && until > nowMs;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * `{ ready, dismissed }` for one campaign. `ready` is false until the device
 * store has been read, so the bar waits instead of flashing in and then
 * hiding for a member who already closed it.
 */
export function useFlashSaleDismissal(campaignId: string | null): {
  readonly ready: boolean;
  readonly dismissed: boolean;
} {
  useSyncExternalStore(subscribe, () => version, () => version);
  const [, setHydratedTick] = useState(0);
  useEffect(() => {
    if (hydrated) return;
    let active = true;
    void hydrateFlashSaleDismissals().then(() => {
      if (active) setHydratedTick((tick) => tick + 1);
    });
    return () => {
      active = false;
    };
  }, []);
  return {
    ready: hydrated,
    dismissed: campaignId ? isFlashSaleCampaignDismissed(campaignId) : false,
  };
}
