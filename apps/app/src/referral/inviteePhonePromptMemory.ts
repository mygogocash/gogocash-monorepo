import {
  accountStorageKey,
  resolveDeviceStore,
  type DeviceStore,
} from "@mobile/storage/deviceStore";

/**
 * #2586 D18: "Not now" on the invited friend's phone prompt, or a tap on
 * "Verify phone", hides the card for 7 days for that account on this
 * device. Only the instant it may show again is stored, under a key that
 * carries the account id (one phone can carry more than one member): no
 * phone number, no inviter.
 *
 * Same safe-storage shape as nameInviterMemory.ts: an injectable store, the
 * shared device store, every access wrapped, and an in-memory copy, so a
 * store that cannot be written still hides the card for the rest of the
 * session.
 */

const STORAGE_KEY_PREFIX = "gogocash.inviteePhonePrompt.v1:";
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

type InviteePhonePromptStore = Pick<DeviceStore, "getItem" | "setItem">;

let storeOverride: InviteePhonePromptStore | null = null;
/** Account id to the instant (ms) the card may show again, this session. */
const sessionSnoozes = new Map<string, number>();

function parseUntil(raw: string | null | undefined): number | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const until = (parsed as Record<string, unknown>).until;
    return typeof until === "number" && Number.isFinite(until) ? until : null;
  } catch {
    return null;
  }
}

/**
 * A stored time more than 7 days in the future is invalid and reads as no
 * snooze (null), so the card can show. A time within 7 days is kept as stored.
 */
function usableStoredSnooze(until: number | null): number | null {
  return until === null || until - SNOOZE_MS > Date.now() ? null : until;
}

/** The later of this session's copy and the stored instant. */
function withSession(accountId: string, stored: number | null): number | null {
  const session = sessionSnoozes.get(accountId);
  if (session === undefined) return stored;
  return stored === null ? session : Math.max(session, stored);
}

/**
 * When (ms) the card may show again for this account, or null when it was
 * never dismissed. Never throws: an unreadable store answers with this
 * session's copy alone.
 */
export async function readInviteePhonePromptSnooze(
  accountId: string,
): Promise<number | null> {
  let stored: number | null = null;
  const key = accountStorageKey(STORAGE_KEY_PREFIX, accountId);
  if (key) {
    try {
      const store = await resolveDeviceStore(storeOverride);
      stored = usableStoredSnooze(
        parseUntil((await store?.getItem(key)) ?? null),
      );
    } catch {
      // Unreadable store: this session's copy below still answers.
    }
  }
  return withSession(accountId, stored);
}

/**
 * The same answer as readInviteePhonePromptSnooze, read at once where the
 * device store is synchronous (web localStorage), so a dismissed card never
 * mounts. Undefined elsewhere, and while a test store is set: the caller then
 * waits for readInviteePhonePromptSnooze.
 */
export function readInviteePhonePromptSnoozeSync(
  accountId: string,
): number | null | undefined {
  const key = accountStorageKey(STORAGE_KEY_PREFIX, accountId);
  if (!key || storeOverride) return undefined;
  try {
    const web = globalThis.localStorage;
    if (!web) return undefined;
    return withSession(
      accountId,
      usableStoredSnooze(parseUntil(web.getItem(key))),
    );
  } catch {
    return undefined;
  }
}

/**
 * Hide the card for this account for 7 days from `nowMs`, and return that
 * instant. The device write is best effort; the session copy holds anyway.
 */
export function snoozeInviteePhonePrompt(
  accountId: string,
  nowMs: number = Date.now(),
): number {
  const until = nowMs + SNOOZE_MS;
  sessionSnoozes.set(accountId, until);
  const key = accountStorageKey(STORAGE_KEY_PREFIX, accountId);
  if (key) {
    const snapshot = JSON.stringify({ until });
    void (async () => {
      try {
        const store = await resolveDeviceStore(storeOverride);
        await store?.setItem(key, snapshot);
      } catch {
        // Quota or private mode: the in-memory copy covers this session.
      }
    })();
  }
  return until;
}

/**
 * @internal Test seam: swap the store and forget this session's copy, as a
 * cold start would (the store itself is kept).
 */
export function setInviteePhonePromptStoreForTests(
  store: InviteePhonePromptStore | null,
): void {
  storeOverride = store;
  sessionSnoozes.clear();
}
