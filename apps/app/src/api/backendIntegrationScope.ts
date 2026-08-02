import type { AccountDataSource } from "@mobile/auth/routeGuard";

/**
 * Legacy API surfaces the native mobile app does not wire under
 * `accountDataSource=backend`. MiniPay web is the exception: SIWE + manual
 * Celo payout are runtime-gated via `isMiniPayRuntime()` (see minipaySiwe.ts).
 */
export const MOBILE_BACKEND_EXCLUDED_INTEGRATIONS = [
  "crossmint-auth",
  "web3-on-chain-withdraw",
  "connect-wallet-auth",
  "crypto-payout-method",
] as const;

/** Prefixes still unused by native mobile; MiniPay web calls these directly. */
export const MOBILE_BACKEND_EXCLUDED_API_PREFIXES = [
  "/auth/sign-in",
] as const;

export function isWeb3ExcludedFromMobileBackend(source: AccountDataSource): boolean {
  return source === "backend";
}

// Providers hidden from the real (backend) app. apple/x/microsoft are disabled
// for launch (founder, 2026-07-12). Telegram + Facebook were RE-ENABLED
// 2026-07-22. Wallet stays hidden unless MiniPay runtime (founder #951).
// Fixtures mode keeps the full parity list.
const BACKEND_HIDDEN_PROVIDER_IDS = new Set([
  "wallet",
  "apple",
  "x",
  "microsoft",
]);

export function resolveAuthSocialProviders<T extends { id: string }>(
  providers: readonly T[],
  source: AccountDataSource,
  options?: { minipayRuntime?: boolean },
): readonly T[] {
  if (!isWeb3ExcludedFromMobileBackend(source)) {
    return providers;
  }

  const hidden = new Set(BACKEND_HIDDEN_PROVIDER_IDS);
  if (options?.minipayRuntime) {
    hidden.delete("wallet");
  }

  return providers.filter((provider) => !hidden.has(provider.id));
}

export const PAYOUT_METHOD_TABS = ["promptpay", "bank", "crypto"] as const;
export type PayoutMethodTab = (typeof PAYOUT_METHOD_TABS)[number];

export function resolvePayoutMethodTabs(
  source: AccountDataSource,
  options?: { minipayRuntime?: boolean },
): readonly PayoutMethodTab[] {
  if (isWeb3ExcludedFromMobileBackend(source) && !options?.minipayRuntime) {
    return PAYOUT_METHOD_TABS.filter((tab) => tab !== "crypto");
  }

  return PAYOUT_METHOD_TABS;
}
