/**
 * What this device remembers about "Did a friend invite you?", per account.
 *
 * - `skipped`: Skip on the post-signup card. That card never comes back; the
 *   Referral page row stays, for the friend who finds the code later.
 * - `resolved`: the question has an answer (an inviter was named, or the API
 *   said the account already has one or the window has closed). Both surfaces
 *   hide for good.
 *
 * Same safe-storage shape as `flashSaleDismissal.ts`: an injectable store,
 * web `localStorage` first, AsyncStorage on native, every access wrapped, and
 * an in-memory copy so a store that cannot be written still holds the answer
 * for the rest of the session. Two flags only: no code, no name.
 *
 * Kept per signed-in account (the session's account scope), never device-wide:
 * one phone can carry more than one member, and what member A answered must
 * not decide what member B is asked. Without an account id nothing is written
 * to the device; the in-memory copy still answers for this session. The first
 * release's device-wide `gogocash.nameInviter.v1` value is never read: it
 * cannot say whose answer it was, so it is applied to nobody.
 */

const STORAGE_KEY_PREFIX = "gogocash.nameInviter.v2:";

/** The in-memory bucket for a session with no account id; never persisted. */
const NO_ACCOUNT = "\u0000no-account";

export type NameInviterMemory = { skipped: boolean; resolved: boolean };

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type NameInviterStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: NameInviterStore | null = null;
const memory = new Map<string, NameInviterMemory>();

function bucketOf(account: string | null): string {
  const id = typeof account === "string" ? account.trim() : "";
  return id ? id : NO_ACCOUNT;
}

function storageKeyOf(bucket: string): string | null {
  return bucket === NO_ACCOUNT ? null : `${STORAGE_KEY_PREFIX}${bucket}`;
}

function sessionCopy(bucket: string): NameInviterMemory {
  return memory.get(bucket) ?? { skipped: false, resolved: false };
}

function webStore(): NameInviterStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<NameInviterStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

function parse(raw: string | null | undefined): NameInviterMemory {
  if (typeof raw !== "string" || !raw)
    return { skipped: false, resolved: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object")
      return { skipped: false, resolved: false };
    const { skipped, resolved } = parsed as Record<string, unknown>;
    return { skipped: skipped === true, resolved: resolved === true };
  } catch {
    return { skipped: false, resolved: false };
  }
}

/**
 * This account's stored answer merged over this session's, so a failed write
 * still counts. `account` is the signed-in account scope, or null for none.
 */
export async function readNameInviterMemory(
  account: string | null,
): Promise<NameInviterMemory> {
  const bucket = bucketOf(account);
  const key = storageKeyOf(bucket);
  let stored: NameInviterMemory = { skipped: false, resolved: false };
  if (key) {
    try {
      const store = await resolveStore();
      stored = parse((await store?.getItem(key)) ?? null);
    } catch {
      // Unreadable store: this session's copy below still answers.
    }
  }
  const current = sessionCopy(bucket);
  const merged = {
    skipped: current.skipped || stored.skipped,
    resolved: current.resolved || stored.resolved,
  };
  memory.set(bucket, merged);
  return merged;
}

function remember(
  account: string | null,
  patch: Partial<NameInviterMemory>,
): void {
  const bucket = bucketOf(account);
  const next = { ...sessionCopy(bucket), ...patch };
  memory.set(bucket, next);
  const key = storageKeyOf(bucket);
  if (!key) return;
  const snapshot = JSON.stringify(next);
  void (async () => {
    try {
      const store = await resolveStore();
      await store?.setItem(key, snapshot);
    } catch {
      // Quota or private mode: the in-memory copy covers this session.
    }
  })();
}

export function rememberNameInviterSkipped(account: string | null): void {
  remember(account, { skipped: true });
}

export function rememberNameInviterResolved(account: string | null): void {
  remember(account, { resolved: true });
}

/** @internal Test seam: swap the persistent store. */
export function setNameInviterStoreForTests(
  store: NameInviterStore | null,
): void {
  storeOverride = store;
}

/** @internal Forget this session's copy, as a cold start would (the store is kept). */
export function resetNameInviterMemoryForTests(): void {
  memory.clear();
}
