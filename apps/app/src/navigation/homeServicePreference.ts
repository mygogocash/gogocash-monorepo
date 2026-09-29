import { useEffect, useSyncExternalStore } from "react";

import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";

/**
 * "Your services" order a member chose on All services (/services), kept on
 * the device (no account field) so Home and All services share one list.
 *
 * The saved order belongs to the signed-in account, not the device: it is
 * stored under a key that carries the account id, so a second member signing
 * in on the same phone never sees the first member's pins. Signed out, Home
 * shows the default grid and nothing is written (an edit made while signed out
 * holds in memory for that session only). The old device-wide key
 * (`gogocash.homeServices.v1`) is never read: nothing tells us whose order it
 * was, so every member starts from the default.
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
const STORAGE_KEY_PREFIX = "gogocash.homeServices.v2.";

/** The per-account storage key. */
export function homeServicePreferenceStorageKey(accountId: string): string {
  return `${STORAGE_KEY_PREFIX}${accountId}`;
}

/** Account ids that are safe to put in a storage key; anything else is not persisted. */
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;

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
/**
 * Whose order is loaded: an account id, `null` while signed out, or
 * `undefined` before any screen has said who is signed in.
 */
let owner: string | null | undefined;
let preference: readonly string[] | null = null;
let hydration: Promise<void> | null = null;
let hydrated = false;
/** A change made this session outranks whatever the store still holds. */
let changedThisSession = false;
/** Bumped on every owner switch, so a read started for one account never lands on another. */
let generation = 0;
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
  owner = undefined;
  preference = null;
  hydration = null;
  hydrated = false;
  changedThisSession = false;
  generation += 1;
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
 * The account a saved order belongs to: the signed-in account id, or `null`
 * when signed out (or when the id cannot be used in a storage key).
 */
export function resolveHomeServicePreferenceOwner(
  accountId: string | null | undefined,
): string | null {
  return typeof accountId === "string" && ACCOUNT_ID.test(accountId)
    ? accountId
    : null;
}

function hydrate(forOwner: string): Promise<void> {
  const readGeneration = generation;
  return (async () => {
    let stored: readonly string[] | null = null;
    try {
      const store = await resolveStore();
      stored = parseStoredHomeServicePreference(
        await store?.getItem(homeServicePreferenceStorageKey(forOwner)),
      );
    } catch {
      // Private browsing / blocked site data: nothing restored.
    }
    // Another account signed in while this read was in flight: drop it.
    if (readGeneration !== generation) return;
    if (!changedThisSession) preference = stored;
    hydrated = true;
    notify();
  })();
}

/**
 * Load the order that belongs to `accountId` (see
 * resolveHomeServicePreferenceOwner). A new owner starts from "no saved
 * order" until its own key has been read; `null` (signed out) is ready at
 * once with the default grid. Safe to call repeatedly for the same owner.
 */
export function activateHomeServicePreferenceOwner(
  accountId: string | null,
): Promise<void> {
  if (owner !== accountId) {
    // Nobody -> signed out keeps an edit already made this session; any other
    // switch starts clean so no order crosses from one person to another.
    if (owner !== undefined || accountId !== null) {
      preference = null;
      changedThisSession = false;
    }
    owner = accountId;
    generation += 1;
    hydrated = accountId === null;
    hydration = accountId === null ? Promise.resolve() : hydrate(accountId);
    notify();
  }
  return hydration ?? Promise.resolve();
}

export function getHomeServicePreference(): readonly string[] | null {
  return preference;
}

/** Save a new order (applied immediately; persisted best-effort for a signed-in account). */
export async function saveHomeServicePreference(
  ids: readonly string[],
): Promise<void> {
  const next = parseStoredHomeServicePreference(JSON.stringify(ids));
  if (!next) return clearHomeServicePreference();
  preference = next;
  changedThisSession = true;
  notify();
  // Signed out: the order holds for this session only; nothing is written.
  if (typeof owner !== "string") return;
  const key = homeServicePreferenceStorageKey(owner);
  try {
    const store = await resolveStore();
    await store?.setItem(key, JSON.stringify(next));
  } catch {
    // Non-fatal: the order holds for this session only.
  }
}

/** Back to the default grid: forget the saved order. */
export async function clearHomeServicePreference(): Promise<void> {
  preference = null;
  changedThisSession = true;
  notify();
  if (typeof owner !== "string") return;
  const key = homeServicePreferenceStorageKey(owner);
  try {
    const store = await resolveStore();
    await store?.removeItem(key);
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
 * `{ ready, preference }` for the signed-in account, shared by every mounted
 * screen: a change on All services re-renders Home's grid without a restart.
 * `ready` is false until that account's saved order has been read (always
 * true while signed out), so a screen can hold its grid back rather than show
 * the default and then swap to the member's order.
 */
export function useHomeServicePreference(): {
  readonly ready: boolean;
  readonly preference: readonly string[] | null;
} {
  const session = useMobileSessionSnapshot();
  const accountOwner = resolveHomeServicePreferenceOwner(
    resolveMobileSessionIdentity(session)?.accountId,
  );
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  useEffect(() => {
    void activateHomeServicePreferenceOwner(accountOwner);
  }, [accountOwner]);
  // Until the effect switches the module over, never show another account's order.
  if (owner !== accountOwner) {
    return { ready: accountOwner === null, preference: null };
  }
  return { ready: hydrated, preference };
}
