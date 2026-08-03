import { Platform } from "react-native";

/**
 * Returning to the top of the listing area after a page change (#1420).
 *
 * Paging from the BOTTOM control is the case that matters: without this the
 * shopper taps "next" and is left staring at row 15 of the new page, which
 * reads as "nothing happened". Mirrors `homeSectionFocus` — web has a real
 * anchor to scroll to, native measures against the shell's ScrollView.
 */

/** Matches the top pagination toolbar's testID (RN Web → data-testid). */
export const WALLET_TX_LIST_ANCHOR_TEST_ID = "wallet-tx-pagination-top";

/**
 * Scroll the transaction listing area back to its top.
 *
 * Web uses the anchor's scrollIntoView; native callers pass a
 * ScrollView.scrollTo fallback via `onNativeScroll` (the shell owns the page
 * scroll, so only the screen can measure against it).
 */
export function scrollWalletListIntoView(onNativeScroll?: () => void): void {
  if (Platform.OS === "web" && typeof document !== "undefined") {
    const node = document.querySelector(
      `[data-testid="${WALLET_TX_LIST_ANCHOR_TEST_ID}"]`,
    );
    if (node && "scrollIntoView" in node) {
      (node as HTMLElement).scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      return;
    }
  }
  onNativeScroll?.();
}
