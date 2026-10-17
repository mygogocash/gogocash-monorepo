/**
 * The device key-value store for small per-device or per-account memory:
 * web `localStorage` first, AsyncStorage on native, `null` when neither can
 * be reached. Callers wrap every read and write in try/catch and keep an
 * in-memory copy, so a store that cannot be written never costs the member
 * what they just did.
 */

/** The subset of Storage/AsyncStorage these modules use, sync or async. */
export type DeviceStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
  removeItem(key: string): Promise<unknown> | unknown;
};

function webStore(): DeviceStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

/**
 * `override` (a test seam) when set, else web `localStorage`, else
 * AsyncStorage, else `null`.
 */
export async function resolveDeviceStore<S extends Partial<DeviceStore>>(
  override?: S | null,
): Promise<S | DeviceStore | null> {
  if (override) return override;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

/**
 * Account ids that are safe to put in a storage key: the account scope from
 * `resolveMobileSessionAccountScope` (an account id, or `jwt-sub:<subject>`
 * when the session has no id) made only of safe characters.
 */
const STORABLE_ACCOUNT_ID = /^(?:jwt-sub:)?[A-Za-z0-9_-]{1,128}$/;

export function isStorableAccountId(
  accountId: string | null | undefined,
): accountId is string {
  return typeof accountId === "string" && STORABLE_ACCOUNT_ID.test(accountId);
}

/** `<prefix><accountId>`, or `null` when the id cannot be used in a key. */
export function accountStorageKey(
  prefix: string,
  accountId: string | null | undefined,
): string | null {
  return isStorableAccountId(accountId) ? `${prefix}${accountId}` : null;
}
