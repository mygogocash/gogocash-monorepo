import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";

import type { ReferralClaim } from "@/types/adminModules";

import { answerLine, inviterWord, type ClaimAnswer } from "./inviteClaimsModel";

/*
 * Invite claims (#5226): the claims a decision's answer holds, the count of
 * list reads sent, and the page that hears each answer, kept per query
 * client. The app's client lives for the whole session, so a remount of the
 * page still finds them; a test's client is its own.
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

/** What the page does with a decision's answer. */
type Answered = (claim: ReferralClaim, answer: ClaimAnswer) => void;

/** The line of an answer that landed while no page was showing. */
type MissedLine = { id: string; text: string; refused: boolean };

type Store = {
  held: HeldClaims;
  reads: number;
  /** The page showing now, which hears every answer; null while none is. */
  page: Answered | null;
  missed: readonly MissedLine[];
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
  read: () => HeldClaims;
  readMissed: () => readonly MissedLine[];
};

const NO_HELD: HeldClaims = {};
const NO_MISSED: readonly MissedLine[] = [];
const stores = new WeakMap<QueryClient, Store>();

function storeOf(client: QueryClient): Store {
  const known = stores.get(client);
  if (known) return known;
  const store: Store = {
    held: NO_HELD,
    reads: 0,
    page: null,
    missed: NO_MISSED,
    listeners: new Set(),
    subscribe: (listener) => {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    read: () => store.held,
    readMissed: () => store.missed,
  };
  stores.set(client, store);
  return store;
}

function changed(store: Store) {
  for (const listener of store.listeners) listener();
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
  changed(store);
}

/** The held claims, read again whenever an answer holds or frees one. */
export function useHeldClaims(client: QueryClient): HeldClaims {
  const store = storeOf(client);
  return useSyncExternalStore(store.subscribe, store.read, () => NO_HELD);
}

/**
 * Hands a decision's answer to the page showing now, which may be a later
 * mount than the one that sent it. With no page showing (the admin left it
 * while the decision ran), its line waits for the next visit; no clear answer
 * needs none, as its hold already says so on the page.
 */
export function tellAnswer(
  client: QueryClient,
  claim: ReferralClaim,
  answer: ClaimAnswer,
) {
  const store = storeOf(client);
  if (store.page) {
    store.page(claim, answer);
    return;
  }
  const line = answerLine(inviterWord(claim), answer);
  if (!line) return;
  store.missed = [...store.missed, { id: claim.id, ...line }];
  changed(store);
}

/** The admin opened a claim or picked a tab: the lines kept for this visit go. */
export function clearMissed(client: QueryClient) {
  const store = storeOf(client);
  if (store.missed.length === 0) return;
  store.missed = NO_MISSED;
  changed(store);
}

/**
 * While the page shows, it hears every decision's answer, a decision sent
 * from an earlier mount included. Returns the lines of answers that landed
 * while no page was showing, until a claim or a tab is picked.
 */
export function useAnswers(
  client: QueryClient,
  answered: Answered,
): readonly MissedLine[] {
  const store = storeOf(client);
  const latest = useRef(answered);
  useEffect(() => {
    latest.current = answered;
  });
  useEffect(() => {
    const hear: Answered = (claim, answer) => latest.current(claim, answer);
    store.page = hear;
    return () => {
      if (store.page === hear) store.page = null;
    };
  }, [store]);
  return useSyncExternalStore(
    store.subscribe,
    store.readMissed,
    () => NO_MISSED,
  );
}
