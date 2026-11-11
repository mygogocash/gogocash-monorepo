import { ADMIN_V2_LOOKUP_PATH } from "@gogocash/contracts";

import client from "@/lib/axios/client";

/**
 * The last records this admin opened from the command palette, in this
 * browser only (#5796, slice 3). The value is record ids. A name, email or
 * phone is never written, even when the caller hands one in beside the id.
 * Each admin has their own key. Reading or writing site data can throw when
 * the browser blocks it, the same way the theme store does (#5753, #5705),
 * so every touch of `localStorage` is guarded and a blocked store is empty.
 *
 * Called from CommandPalette (open and the empty-query list) and from
 * FrameProfileMenu after a confirmed sign-out.
 */

const PREFIX = "gogocash.admin.palette.recent.";
const CAP = 10;
const MISSING = "This record is no longer available.";

type Store = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/** The browser store, or null when reading it throws (site data blocked). */
function storage(): Store | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function keyFor(adminId: string): string | null {
  const id = adminId.trim();
  if (!id) return null;
  return PREFIX + encodeURIComponent(id);
}

/**
 * An id this browser may remember: a 24-hex id with an optional `t_`
 * prefix, the same allowlist as `linkedSearchHref`. Order numbers and other
 * digit strings may be phones, so they are searchable but never stored.
 */
function isStorableRecordId(raw: string): boolean {
  return /^(?:t_)?[0-9a-f]{24}$/i.test(raw.trim());
}

/** The id on a string or `{ id }`, when it is one this browser may store. */
function recordId(record: unknown): string | null {
  const raw =
    typeof record === "string"
      ? record
      : typeof record === "object" && record !== null && "id" in record
        ? (record as { id?: unknown }).id
        : undefined;
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return isStorableRecordId(id) ? id : null;
}

function readIds(adminId: string): string[] {
  const key = keyFor(adminId);
  const store = storage();
  if (!key || !store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || !isStorableRecordId(item)) continue;
      const id = item.trim();
      if (ids.includes(id)) continue;
      ids.push(id);
      if (ids.length === CAP) break;
    }
    return ids;
  } catch {
    return [];
  }
}

function writeIds(adminId: string, ids: readonly string[]): void {
  const key = keyFor(adminId);
  const store = storage();
  if (!key || !store) return;
  try {
    if (ids.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify(ids));
  } catch {
    /* site data blocked: the list stays as it was */
  }
}

/** This admin's recent record ids, newest first. Empty when unknown or blocked. */
export function readRecentRecords(adminId: string): string[] {
  try {
    return readIds(adminId);
  } catch {
    return [];
  }
}

/** Puts a record id at the front of this admin's list. Personal fields are dropped. */
export function rememberRecentRecord(adminId: string, record: unknown): void {
  try {
    const id = recordId(record);
    if (!id) return;
    const rest = readIds(adminId).filter((item) => item !== id);
    writeIds(adminId, [id, ...rest].slice(0, CAP));
  } catch {
    /* site data blocked */
  }
}

/** Drops one id from this admin's list. Other admins are left as they are. */
export function forgetRecentRecord(adminId: string, id: string): void {
  try {
    writeIds(
      adminId,
      readIds(adminId).filter((item) => item !== id),
    );
  } catch {
    /* site data blocked */
  }
}

/**
 * Drops every admin's list in this browser, after a confirmed sign-out on
 * any path. The theme and the mock marker stay.
 */
export function clearAllRecentRecords(): void {
  try {
    const store = window.localStorage;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    /* site data blocked: there is no list to clear */
  }
}

/** Drops this admin's list. Other admins, the theme and the mock marker stay. */
export function clearRecentRecords(adminId: string): void {
  try {
    const key = keyFor(adminId);
    const store = storage();
    if (!key || !store) return;
    store.removeItem(key);
  } catch {
    /* site data blocked: there is no list to clear */
  }
}

function httpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status =
    (error as { response?: { status?: unknown } | null }).response?.status ??
    (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

/** A lookup that answered 404, or an empty lookup treated as one. */
export function isMissingRecord(error: unknown): boolean {
  return httpStatus(error) === 404;
}

/**
 * What a missing record says. Axios's own "status code" line is not the
 * server's words, so it is replaced with the fixed sentence.
 */
export function missingRecordWords(error: unknown): string {
  if (
    error instanceof Error &&
    error.message !== "" &&
    !/status code/i.test(error.message)
  ) {
    return error.message;
  }
  return MISSING;
}

/**
 * Whether this id still opens. Lookup answers 200 with empty arrays when
 * nothing matches, so that answer is a missing record. A 403 or a 404 from
 * the client is passed through for the palette to show.
 */
export async function probeRecentRecord(id: string): Promise<void> {
  const response = (await client.post(ADMIN_V2_LOOKUP_PATH, { q: id })) as {
    data?: { members?: unknown; records?: unknown };
  };
  const members = Array.isArray(response.data?.members)
    ? response.data.members
    : [];
  const records = Array.isArray(response.data?.records)
    ? response.data.records
    : [];
  if (members.length + records.length === 0) {
    throw Object.assign(new Error(MISSING), { status: 404 });
  }
}
