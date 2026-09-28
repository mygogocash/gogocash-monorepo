import type { GoGoPassUpsellSurface } from "./gogoPassUpsellModel";

/*
 * Weekly frequency cap for the GoGoPass upsell rows (brief section 2: "once a
 * week"). Stored on the DEVICE, like the GoGoSpend intro: the value is only a
 * millisecond timestamp under a per-surface key, never an account id or any
 * other identifier. A shown row restarts the week, and so does a dismissal.
 *
 * Fail closed: when the store is missing or throws on read, the row stays
 * hidden. An upsell can be missed; it must never repeat because the cap could
 * not be read (private browsing, blocked site data).
 */

export const GOGOPASS_UPSELL_CAP_MS = 7 * 24 * 60 * 60 * 1000;

const KEY_PREFIX = "gogocash.gogopass.upsell.v1";

export function goGoPassUpsellCapKey(surface: GoGoPassUpsellSurface): string {
  return `${KEY_PREFIX}.${surface}`;
}

/** Open when never shown or shown at least a week ago; a future stamp keeps it closed. */
export function isGoGoPassUpsellCapOpen(lastShownAt: number | null, now: number): boolean {
  return lastShownAt === null || now - lastShownAt >= GOGOPASS_UPSELL_CAP_MS;
}

export function parseGoGoPassUpsellShownAt(raw: string | null): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type GoGoPassUpsellCapStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: GoGoPassUpsellCapStore | null = null;

/** Node suites have no `localStorage` and are not "web", so the store is injectable. */
export function setGoGoPassUpsellCapStoreForTests(store: GoGoPassUpsellCapStore | null): void {
  storeOverride = store;
}

function webStore(): GoGoPassUpsellCapStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<GoGoPassUpsellCapStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

export async function readGoGoPassUpsellCap(
  surface: GoGoPassUpsellSurface,
  now: number,
): Promise<"open" | "closed"> {
  try {
    const store = await resolveStore();
    if (!store) return "closed";
    const raw = await store.getItem(goGoPassUpsellCapKey(surface));
    return isGoGoPassUpsellCapOpen(parseGoGoPassUpsellShownAt(raw), now) ? "open" : "closed";
  } catch {
    return "closed";
  }
}

export async function recordGoGoPassUpsellShown(
  surface: GoGoPassUpsellSurface,
  now: number,
): Promise<void> {
  try {
    const store = await resolveStore();
    await store?.setItem(goGoPassUpsellCapKey(surface), String(Math.trunc(now)));
  } catch {
    // Non-fatal: at worst the row can show again before the week is up.
  }
}
