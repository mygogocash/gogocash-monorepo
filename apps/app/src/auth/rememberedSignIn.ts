import { useEffect, useSyncExternalStore } from "react";

import { resolveDeviceStore, type DeviceStore } from "@mobile/storage/deviceStore";

/**
 * What this phone remembers about the last sign-in, for sign-in B1's Welcome
 * back (owner, 2026-10-24: "B use the current design + B1"): the member's
 * first name and the method they used. Nothing else: no phone number, no
 * email, no account id, no token. A signed-out member is greeted by name and
 * offered the same way in again.
 *
 * Per device, not per account, because it is read while nobody is signed in.
 * It is NOT a session and unlocks nothing; Welcome back only starts the normal
 * sign-in. It is forgotten when the member taps "Not <name>? Use another
 * account", when the account is deleted (`useAccountDataRights` and today's
 * Account Settings page), and when a later sign-in uses a method Welcome back
 * cannot offer.
 *
 * Same safe-storage shape as `lib/hapticsPreference`: the shared device store
 * (web localStorage, native AsyncStorage; non-secret storage, the idiom of the
 * other UI memories), an injectable store for the node suite, every access
 * wrapped in try/catch, an in-memory copy so a store that cannot be written
 * still holds for the session, and a change made this session that outranks a
 * read still in flight (so "Not you" can never be undone by a slow read).
 */
export const REMEMBERED_SIGN_IN_STORAGE_KEY = "gogocash.signIn.remembered.v1";

/** The ways Welcome back can offer again: the guide's providers, phone and email. */
export const REMEMBERED_SIGN_IN_METHODS = ["line", "google", "apple", "facebook", "phone", "email"] as const;
export type RememberedSignInMethod = (typeof REMEMBERED_SIGN_IN_METHODS)[number];

export type RememberedSignIn = {
  /** First name only, or null when the account has none worth showing. */
  readonly name: string | null;
  readonly method: RememberedSignInMethod;
};

const MAX_NAME_LENGTH = 30;

/**
 * Usernames the API writes when the member gave none (`auth.service.ts`):
 * greeting "Welcome back, LINE" or "Welcome back, MiniPay" would be wrong.
 */
const PLACEHOLDER_USERNAME = /^(?:line user$|minipay\s)/i;

/**
 * A first name is letters, with the combining marks Thai and decomposed
 * Vietnamese need (`\p{M}`), and an inner hyphen or apostrophe. Anything with
 * a digit, "@", "." or "_" is an email prefix, a phone number or a handle the
 * API derived, not a name, so it is never put on the phone.
 */
const FIRST_NAME = /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*$/u;

/**
 * The first name Home's "Hi {name}!" greeting would use (`session.username`,
 * trimmed), cut to its first word; null when there is none or it does not look
 * like a name.
 */
export function firstNameForWelcome(username: unknown): string | null {
  if (typeof username !== "string") return null;
  const trimmed = username.trim();
  if (!trimmed || PLACEHOLDER_USERNAME.test(trimmed)) return null;
  const first = trimmed.split(/\s+/u)[0].normalize("NFC");
  if (first.length > MAX_NAME_LENGTH || !FIRST_NAME.test(first)) return null;
  return first;
}

/** The provider id or "phone" / "email", if Welcome back can offer it again. */
export function toRememberedSignInMethod(id: string): RememberedSignInMethod | null {
  return (REMEMBERED_SIGN_IN_METHODS as readonly string[]).includes(id)
    ? (id as RememberedSignInMethod)
    : null;
}

/** The stored value, re-checked: a value that does not parse reads as nothing remembered. */
export function parseRememberedSignIn(raw: string | null | undefined): RememberedSignIn | null {
  if (typeof raw !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as { name?: unknown; method?: unknown };
  const method = typeof record.method === "string" ? toRememberedSignInMethod(record.method) : null;
  if (!method) return null;
  const name = firstNameForWelcome(record.name);
  return { method, name: name !== null && name === record.name ? name : null };
}

let storeOverride: DeviceStore | null = null;
let current: RememberedSignIn | null = null;
let hydrated = false;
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

/** undefined until the first read has landed, then the remembered sign-in or null. */
function snapshot(): RememberedSignIn | null | undefined {
  return hydrated ? current : undefined;
}

function settle(next: RememberedSignIn | null): void {
  current = next;
  hydrated = true;
  notify();
}

/** Read the stored value once. Safe to call repeatedly; never throws. */
export function hydrateRememberedSignIn(): Promise<void> {
  if (!hydration) {
    hydration = (async () => {
      let stored: RememberedSignIn | null = null;
      try {
        const store = await resolveDeviceStore(storeOverride);
        stored = parseRememberedSignIn(await store?.getItem(REMEMBERED_SIGN_IN_STORAGE_KEY));
      } catch {
        // Private browsing / blocked storage: nothing remembered.
      }
      if (changedThisSession) return;
      settle(stored);
    })();
  }
  return hydration;
}

/** The remembered sign-in, after the first read. */
export async function readRememberedSignIn(): Promise<RememberedSignIn | null> {
  await hydrateRememberedSignIn();
  return current;
}

/**
 * After a successful sign-in: keep the first name (from the session's
 * username) and the method. A method Welcome back cannot offer (Telegram, a
 * wallet) forgets instead, so the next greeting never names the wrong way in.
 */
export async function rememberSignIn({
  method,
  username,
}: {
  method: string;
  username: unknown;
}): Promise<void> {
  const known = toRememberedSignInMethod(method);
  if (!known) {
    await forgetRememberedSignIn();
    return;
  }
  const entry: RememberedSignIn = { method: known, name: firstNameForWelcome(username) };
  changedThisSession = true;
  settle(entry);
  try {
    const store = await resolveDeviceStore(storeOverride);
    await store?.setItem(REMEMBERED_SIGN_IN_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Non-fatal: remembered for this session only.
  }
}

/** "Not <name>?", account deletion: take it off the phone. */
export async function forgetRememberedSignIn(): Promise<void> {
  changedThisSession = true;
  settle(null);
  try {
    const store = await resolveDeviceStore(storeOverride);
    await store?.removeItem?.(REMEMBERED_SIGN_IN_STORAGE_KEY);
  } catch {
    // Non-fatal: forgotten for this session; the next launch may read it again.
  }
}

function nothing(): null {
  return null;
}

/**
 * The remembered sign-in for a mounted screen: undefined while the first read
 * is in flight. With `enabled` false (the B1 flag off) the phone is not read
 * at all and the answer is null.
 */
export function useRememberedSignIn(enabled = true): RememberedSignIn | null | undefined {
  useEffect(() => {
    if (enabled) void hydrateRememberedSignIn();
  }, [enabled]);
  return useSyncExternalStore(subscribe, enabled ? snapshot : nothing, enabled ? snapshot : nothing);
}

export function setRememberedSignInStoreForTests(store: DeviceStore | null): void {
  storeOverride = store;
}

/** Forget the in-memory state, as a cold start would (the store is kept). */
export function resetRememberedSignInForTests(): void {
  current = null;
  hydrated = false;
  changedThisSession = false;
  hydration = null;
  notify();
}
