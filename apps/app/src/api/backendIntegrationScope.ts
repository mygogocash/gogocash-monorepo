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
export const MOBILE_BACKEND_EXCLUDED_API_PREFIXES = ["/auth/sign-in"] as const;

export function isWeb3ExcludedFromMobileBackend(
  source: AccountDataSource,
): boolean {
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
  options?: {
    minipayRuntime?: boolean;
    nativeAppleEnabled?: boolean;
    nativeFacebookEnabled?: boolean;
    nativeGoogleEnabled?: boolean;
    platform?: string;
  },
): readonly T[] {
  if (!isWeb3ExcludedFromMobileBackend(source)) {
    return providers;
  }

  const hidden = new Set(BACKEND_HIDDEN_PROVIDER_IDS);
  if (options?.minipayRuntime) {
    hidden.delete("wallet");
  }

  const sourceProviders = providers.filter(
    (provider) => !hidden.has(provider.id),
  );

  if (!options?.platform || options.platform === "web") {
    return sourceProviders;
  }

  // iOS answers Guideline 4.8 with Sign in with Apple, and Google rides along.
  //
  // Apple rejected submission 64251591-0394-46a3-a9d5-10d3111b83bd under 4.8:
  // an app that uses a third-party login service must also offer an equivalent
  // option — one that limits collection to name and email, lets the user keep
  // that email private, and does not collect in-app interactions for advertising.
  // Sign in with Apple is the option Apple names. Google alone still trips the
  // rule, which is why narrowing native to Google (#1730) did not clear it and
  // why the interim fix removed every provider on iOS.
  //
  // Apple and Google are restored TOGETHER and must stay that way: shipping
  // Google without Apple re-triggers 4.8 immediately.
  //
  // Apple is ordered FIRST. `webAuthPage.socialProviders` lists google at index 1
  // and apple at index 4, so registry order would put Google above the option
  // that satisfies the rule — 4.8 and the Sign in with Apple HIG both expect the
  // equivalent option to be at least as prominent. Sorting here leaves the shared
  // registry, and the exact 8-label array pinned by auth-design-parity, untouched.
  if (options.platform === "ios") {
    // Apple is load-bearing, not just first. If the availability probe fails —
    // module missing from the binary, or the OS cannot honour it — Google must go
    // with it, because Google standing alone is the exact 4.8 violation this
    // change exists to fix. Falling back to phone plus email is a worse sign-in
    // screen and a shippable one; falling back to Google alone is a rejection.
    if (options.nativeAppleEnabled !== true) {
      return [];
    }
    const iosAllowed = new Map<string, boolean>([
      ["apple", true],
      ["google", options.nativeGoogleEnabled === true],
    ]);
    // Filter over `providers`, not `sourceProviders`: apple sits in
    // BACKEND_HIDDEN_PROVIDER_IDS (it stays hidden on web) and has already been
    // stripped above, so filtering the narrowed list could never surface it.
    return providers.filter((provider) => iosAllowed.get(provider.id) === true)
      .slice()
      .sort((a, b) => Number(b.id === "apple") - Number(a.id === "apple"));
  }

  // Android native sign-in is phone plus Google only (founder, 2026-08-13).
  //
  // LINE and Telegram rely on browser-only OAuth/widget flows, so they could
  // never complete on a native surface. Facebook is withdrawn for a different
  // reason: the flow reached Firebase as a web-method credential and failed
  // with "[auth/unknown] Exception in HostFunction: Sign in with Facebook is
  // not supported via this method; the Facebook TOS dictate that you must use
  // the Facebook Android SDK for Facebook login." Rather than leave a button
  // that always fails, it is hidden until that path is proven end to end.
  //
  // `nativeFacebookEnabled` is intentionally NOT consulted: the native Meta SDK
  // seam in auth/nativeFacebookAuth.ts stays in place for a future re-enable,
  // but no environment configuration may surface the button before then.
  return sourceProviders.filter((provider) => {
    if (provider.id === "google") {
      return options.nativeGoogleEnabled === true;
    }
    return false;
  });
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
