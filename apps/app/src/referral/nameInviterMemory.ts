/**
 * What this device remembers about "Did a friend invite you?".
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
 * for the rest of the session. Two flags only: no code, no name, no account.
 */

const STORAGE_KEY = "gogocash.nameInviter.v1";

export type NameInviterMemory = { skipped: boolean; resolved: boolean };

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type NameInviterStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: NameInviterStore | null = null;
let memory: NameInviterMemory = { skipped: false, resolved: false };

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

/** The stored answer merged over this session's, so a failed write still counts. */
export async function readNameInviterMemory(): Promise<NameInviterMemory> {
  let stored: NameInviterMemory = { skipped: false, resolved: false };
  try {
    const store = await resolveStore();
    stored = parse((await store?.getItem(STORAGE_KEY)) ?? null);
  } catch {
    // Unreadable store: this session's copy below still answers.
  }
  memory = {
    skipped: memory.skipped || stored.skipped,
    resolved: memory.resolved || stored.resolved,
  };
  return memory;
}

function remember(patch: Partial<NameInviterMemory>): void {
  memory = { ...memory, ...patch };
  const snapshot = JSON.stringify(memory);
  void (async () => {
    try {
      const store = await resolveStore();
      await store?.setItem(STORAGE_KEY, snapshot);
    } catch {
      // Quota or private mode: the in-memory copy covers this session.
    }
  })();
}

export function rememberNameInviterSkipped(): void {
  remember({ skipped: true });
}

export function rememberNameInviterResolved(): void {
  remember({ resolved: true });
}

/** @internal Test seam: swap the persistent store. */
export function setNameInviterStoreForTests(
  store: NameInviterStore | null,
): void {
  storeOverride = store;
}

/** @internal Forget this session's copy, as a cold start would (the store is kept). */
export function resetNameInviterMemoryForTests(): void {
  memory = { skipped: false, resolved: false };
}
