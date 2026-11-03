import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

/*
 * Invite claims (#5226): the claims a decision's answer holds, and the count
 * of list reads sent, kept per query client. The app's client lives for the
 * whole session, so a remount of the page still finds them; a test's client
 * is its own.
 */

/**
 * A claim held after an answer: `at` is the number of the last list read sent
 * before the answer, `name` is the inviter the page line names, and
 * `outcome` is "unknown" for no clear answer, else what was settled.
 */
export type HeldClaim = {
  at: number;
  name: string;
  outcome: "unknown" | "approved" | "rejected";
};

type HeldClaims = Readonly<Record<string, HeldClaim>>;

type Store = {
  held: HeldClaims;
  reads: number;
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
  read: () => HeldClaims;
};

const NO_HELD: HeldClaims = {};
const stores = new WeakMap<QueryClient, Store>();

function storeOf(client: QueryClient): Store {
  const known = stores.get(client);
  if (known) return known;
  const store: Store = {
    held: NO_HELD,
    reads: 0,
    listeners: new Set(),
    subscribe: (listener) => {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    read: () => store.held,
  };
  stores.set(client, store);
  return store;
}

/** Numbers a list read as it is sent. */
export function sendListRead(client: QueryClient): number {
  const store = storeOf(client);
  store.reads += 1;
  return store.reads;
}

/**
 * After an answer: no clear answer or a settled one holds the claim until a
 * list read sent after now; a refusal, which saved nothing, frees it. A newer
 * answer always replaces an older one.
 */
export function holdClaim(
  client: QueryClient,
  claimId: string,
  hold: Omit<HeldClaim, "at"> | null,
) {
  const store = storeOf(client);
  const { [claimId]: _replaced, ...rest } = store.held;
  store.held = hold
    ? { ...rest, [claimId]: { ...hold, at: store.reads } }
    : rest;
  for (const listener of store.listeners) listener();
}

/** The held claims, read again whenever an answer holds or frees one. */
export function useHeldClaims(client: QueryClient): HeldClaims {
  const store = storeOf(client);
  return useSyncExternalStore(store.subscribe, store.read, () => NO_HELD);
}
