import { useEffect, useSyncExternalStore } from "react";

/**
 * "Your services" order a member chose on All services (/services), kept on
 * the device (no account field) so Home and All services share one list.
 *
 * Same safe-storage shape as `screens/home/flashSale/flashSaleDismissal.ts`:
 * an injectable store (the suite runs on node), web `localStorage` first,
 * AsyncStorage on native, every access wrapped in try/catch, and an in-memory
 * value that wins for the rest of the session when the store cannot be
 * written. Only registry service ids are stored — no labels or copy.
 *
 * `null` means "no saved order": resolveHomeCustomerServices then keeps
 * today's default grid exactly. Reset removes the key rather than saving the
 * default list, so a later change to the default reaches this member too.
 */
export const HOME_SERVICE_PREFERENCE_STORAGE_KEY = "gogocash.homeServices.v1";

/** Bound on stored ids; the registry has about a dozen services. */
const MAX_STORED_IDS = 32;
const SERVICE_ID = /^[a-z0-9-]{1,64}$/;

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type HomeServicePreferenceStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
  removeItem(key: string): Promise<unknown> | unknown;
};

let storeOverride: HomeServicePreferenceStore | null = null;
let preference: readonly string[] | null = null;
let hydration: Promise<void> | null = null;
let hydrated = false;
/** A change made this session outranks whatever the store still holds. */
let changedThisSession = false;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function setHomeServicePreferenceStoreForTests(
  store: HomeServicePreferenceStore | null,
): void {
  storeOverride = store;
}

/** Forget the in-memory state, as a cold start would (the store is kept). */
export function resetHomeServicePreferenceForTests(): void {
  preference = null;
  hydration = null;
  hydrated = false;
  changedThisSession = false;
  notify();
}

function webStore(): HomeServicePreferenceStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<HomeServicePreferenceStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

/**
 * Stored JSON → ordered, de-duplicated service ids, or `null` for anything
 * missing, corrupt or empty (which reads as "no saved order").
 */
export function parseStoredHomeServicePreference(
  raw: string | null | undefined,
): readonly string[] | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const ids: string[] = [];
    for (const id of parsed) {
      if (typeof id !== "string" || !SERVICE_ID.test(id) || ids.includes(id))
        continue;
      ids.push(id);
      if (ids.length >= MAX_STORED_IDS) break;
    }
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}

/**
 * Read the device store once. Safe to call repeatedly; an unreadable store
 * reads as "no saved order" (the default grid beats a Home that cannot render).
 */
export function hydrateHomeServicePreference(): Promise<void> {
  if (!hydration) {
    hydration = (async () => {
      try {
        const store = await resolveStore();
        const stored = parseStoredHomeServicePreference(
          await store?.getItem(HOME_SERVICE_PREFERENCE_STORAGE_KEY),
        );
        if (!changedThisSession) preference = stored;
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

export function getHomeServicePreference(): readonly string[] | null {
  return preference;
}

/** Save a new order (applied immediately; persisted best-effort). */
export async function saveHomeServicePreference(
  ids: readonly string[],
): Promise<void> {
  const next = parseStoredHomeServicePreference(JSON.stringify(ids));
  if (!next) return clearHomeServicePreference();
  preference = next;
  changedThisSession = true;
  notify();
  try {
    const store = await resolveStore();
    await store?.setItem(
      HOME_SERVICE_PREFERENCE_STORAGE_KEY,
      JSON.stringify(next),
    );
  } catch {
    // Non-fatal: the order holds for this session only.
  }
}

/** Back to the default grid: forget the saved order. */
export async function clearHomeServicePreference(): Promise<void> {
  preference = null;
  changedThisSession = true;
  notify();
  try {
    const store = await resolveStore();
    await store?.removeItem(HOME_SERVICE_PREFERENCE_STORAGE_KEY);
  } catch {
    // Non-fatal: the default holds for this session; a restart may restore the old order.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * `{ ready, preference }`, shared by every mounted screen: a change on All
 * services re-renders Home's grid without a restart. `ready` is false until
 * the device store has been read.
 */
export function useHomeServicePreference(): {
  readonly ready: boolean;
  readonly preference: readonly string[] | null;
} {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  useEffect(() => {
    if (!hydrated) void hydrateHomeServicePreference();
  }, []);
  return { ready: hydrated, preference };
}
