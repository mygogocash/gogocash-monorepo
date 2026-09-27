// "Something else is on screen" signal for the native first-run consent alert.
//
// Owner default 2026-09-27: the OS consent alert waits while the admin
// app-open popup (AppOpenPopupModal) or the Terms re-acceptance notice
// (LegalReacceptanceGate, including a status fetch in flight) is showing, so a
// member never gets two prompts on top of each other. Welcome & Get started §5
// adds the first-run screens it must never stack on: /onboarding, /login and
// "You're in" (/welcome) report while focused (useFocusedConsentPromptBlocker),
// and the guest "How cashback works" sheet and the push pre-prompt sheet
// report while visible. None of them knows about
// the alert, and they live in different parts of the tree (routes, Home,
// AppProviders), so each one reports here while it is visible and the alert
// reads the union. The push pre-prompt reads the same union before it asks.
//
// Tokens are per mount, not per component name: a desktop <-> mobile branch
// swap can briefly mount the popup twice, and one mount clearing must not
// clear the other.

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

const activeBlockers = new Set<object>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function setConsentPromptBlocker(token: object, active: boolean): void {
  const wasActive = activeBlockers.has(token);
  if (active === wasActive) return;
  if (active) {
    activeBlockers.add(token);
  } else {
    activeBlockers.delete(token);
  }
  notify();
}

export function isConsentPromptBlocked(): boolean {
  return activeBlockers.size > 0;
}

/** True while any overlay other than `self` reports that it is on screen. */
export function isConsentPromptBlockedByOthers(self: object): boolean {
  for (const token of activeBlockers) {
    if (token !== self) return true;
  }
  return false;
}

export function subscribeConsentPromptBlockers(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Report "this overlay is on screen" for as long as `active` is true and the
 * caller is mounted. Returns this mount's token, stable for its lifetime, for
 * an overlay that also waits for the others (`useConsentPromptBlockedByOthers`).
 */
export function useConsentPromptBlocker(active: boolean): object {
  const tokenRef = useRef<object | null>(null);
  if (tokenRef.current === null) tokenRef.current = {};
  useEffect(() => {
    const token = tokenRef.current as object;
    setConsentPromptBlocker(token, active);
    return () => setConsentPromptBlocker(token, false);
  }, [active]);
  return tokenRef.current;
}

/** True while any overlay reports that it is on screen. */
export function useConsentPromptBlocked(): boolean {
  return useSyncExternalStore(
    subscribeConsentPromptBlockers,
    isConsentPromptBlocked,
    isConsentPromptBlocked,
  );
}

/**
 * True while any overlay except the caller's own mount (`self`, the token
 * `useConsentPromptBlocker` returned) reports that it is on screen. For an
 * overlay that holds the consent alert while it waits its own turn: reading
 * the whole union would wait on its own hold forever.
 */
export function useConsentPromptBlockedByOthers(self: object): boolean {
  const read = useCallback(() => isConsentPromptBlockedByOthers(self), [self]);
  return useSyncExternalStore(subscribeConsentPromptBlockers, read, read);
}

export function resetConsentPromptBlockersForTests(): void {
  activeBlockers.clear();
  notify();
}
