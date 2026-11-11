import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";

import { resolveDeviceStore, type DeviceStore } from "@mobile/storage/deviceStore";

/**
 * The money card's eye (founder request 9 Nov 2026, wallet show/hide eye,
 * option A, after the Plasma One app): one choice that hides the member's
 * cashback amounts as "*****", the unit kept.
 *
 * One choice for every surface that follows it: the guide Wallet (money card,
 * status tiles, transaction rows and their detail sheet, the still-owed
 * notice), its full transaction list, Profile's money card and Home's
 * Withdrawable card, and the classic layouts those pages use when the design
 * mix is off or the window is 1024 px or wider (wallet summary, phone hero,
 * transaction rows, the desktop header pill and its menu, and the MyCashback
 * setup card). The withdraw pages never read it and always show real numbers.
 * The home-screen widget keeps its own switch.
 *
 * Shown by default, per device and not per account, like the widget's "Hide
 * amounts": it is about who can see this phone's screen, so it outlives a
 * sign-out. It is kept only in the device store (web localStorage, native
 * AsyncStorage) and never sent to the server. Same safe-storage shape as
 * lib/hapticsPreference: an injectable store for the node suite, every access
 * in try/catch, and a tap made this session outranks a read still in flight.
 * app/_layout.tsx starts the read at launch, so a member who hid amounts does
 * not see them while the stored choice loads.
 */
export const HIDE_AMOUNTS_STORAGE_NAME = "gogocash.hideAmounts.v1";

/** Stands in for a hidden figure. Fixed length, so it says nothing about the balance. */
export const MASKED_AMOUNT = "*****";

/** What a screen reader hears for a hidden figure instead of asterisks (through tc). */
export const AMOUNT_HIDDEN_COPY = "Amount hidden";

/** The founder's default: amounts show until the member hides them. */
const HIDDEN_BY_DEFAULT = false;

let storeOverride: DeviceStore | null = null;
let hidden = HIDDEN_BY_DEFAULT;
let changedThisSession = false;
let hydration: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** "hidden" / "shown" as stored, or null for anything missing or unrecognised (the default holds). */
export function parseStoredHideAmounts(raw: string | null | undefined): boolean | null {
  if (raw === "hidden") return true;
  if (raw === "shown") return false;
  return null;
}

/** Whether amounts are hidden right now. */
export function areAmountsHidden(): boolean {
  return hidden;
}

/** Read the stored choice once. Safe to call repeatedly; never throws. */
export function hydrateHideAmounts(): Promise<void> {
  if (!hydration) {
    hydration = (async () => {
      let stored: boolean | null = null;
      try {
        const store = await resolveDeviceStore(storeOverride);
        stored = parseStoredHideAmounts(await store?.getItem(HIDE_AMOUNTS_STORAGE_NAME));
      } catch {
        // Private browsing / blocked storage: the default (shown) holds.
      }
      if (stored === null || changedThisSession || stored === hidden) return;
      hidden = stored;
      notify();
    })();
  }
  return hydration;
}

/** Hide or show amounts: applied at once everywhere, remembered on this device best-effort. */
export async function setAmountsHidden(next: boolean): Promise<void> {
  changedThisSession = true;
  if (hidden !== next) {
    hidden = next;
    notify();
  }
  try {
    const store = await resolveDeviceStore(storeOverride);
    await store?.setItem(HIDE_AMOUNTS_STORAGE_NAME, next ? "hidden" : "shown");
  } catch {
    // Non-fatal: the choice holds for this session only.
  }
}

/** The choice, shared by every mounted surface. */
export function useAmountsHidden(): boolean {
  useEffect(() => {
    void hydrateHideAmounts();
  }, []);
  return useSyncExternalStore(subscribe, areAmountsHidden, areAmountsHidden);
}

/**
 * A money text with its figure hidden and its unit kept: "฿3,504.60" →
 * "฿*****", "633.60 THB" → "***** THB", "+120.00" → "*****". The sign goes
 * with the figure. Text with no digit ("—" while a figure loads) has nothing
 * to hide and comes back as it is.
 */
export function maskAmountText(text: string): string {
  if (!/\d/.test(text)) return text;
  if (text.includes("฿")) return `฿${MASKED_AMOUNT}`;
  const code = /\b([A-Z]{3})$/.exec(text.trim())?.[1];
  return code ? `${MASKED_AMOUNT} ${code}` : MASKED_AMOUNT;
}

/**
 * Accessibility props for a hidden figure: screen readers hear `label`
 * ("Amount hidden"), never the asterisks. A phone reads a text's label in
 * place of its words. On the web an aria-label on plain text is not reliably
 * read, so the figure is also an image there, whose label replaces what it
 * draws (the star-rating pattern).
 */
export function hiddenAmountA11y(label: string): { accessibilityLabel: string; role?: "img" } {
  return Platform.OS === "web" ? { accessibilityLabel: label, role: "img" } : { accessibilityLabel: label };
}

export function setHideAmountsStoreForTests(store: DeviceStore | null): void {
  storeOverride = store;
}

/** Forget the in-memory choice, as a cold start would (the store is kept). */
export function resetHideAmountsForTests(): void {
  hidden = HIDDEN_BY_DEFAULT;
  changedThisSession = false;
  hydration = null;
  notify();
}
