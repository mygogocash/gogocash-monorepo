/**
 * Wait until a wallet activity has handed control back to the app (B0 device
 * capture, #2993). Android delivers the wallet activity's result before
 * onResume, and React Native reports onResume as AppState "active", so once
 * the app is active again the previous session's late RESULT_CANCELED has
 * been dispatched and can no longer reject the next session.
 */

export type AppStateLike = {
  readonly currentState: string | null | undefined;
  addEventListener(
    type: "change",
    listener: (state: string) => void,
  ): { remove(): void };
};

export const WALLET_HAND_BACK_TIMEOUT_MS = 2_000;
export const WALLET_HAND_BACK_SETTLE_MS = 250;

export function createWalletHandBackWaiter(
  appState: AppStateLike,
  options: { timeoutMs?: number; settleMs?: number } = {},
): () => Promise<void> {
  const timeoutMs = options.timeoutMs ?? WALLET_HAND_BACK_TIMEOUT_MS;
  const settleMs = options.settleMs ?? WALLET_HAND_BACK_SETTLE_MS;
  return () =>
    new Promise<void>((resolve) => {
      if (appState.currentState === "active") {
        setTimeout(resolve, settleMs);
        return;
      }
      let settled = false;
      let subscription: { remove(): void } | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        subscription?.remove();
        setTimeout(resolve, settleMs);
      };
      // The timeout bounds the wait if no "active" event ever arrives.
      const timer = setTimeout(finish, timeoutMs);
      subscription = appState.addEventListener("change", (state) => {
        if (state === "active") finish();
      });
    });
}
