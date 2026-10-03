import {
  isStablecoinOnlyMarket,
  violatesIosEquivalentLoginRule,
  type AuthProviderId,
  type CountryRecord,
  type PlatformProviderAvailability,
} from "@gogocash/contracts";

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

/**
 * Apply the admin matrix as a NARROWING filter and nothing else.
 *
 * `false` removes a provider. `true` and absent both keep whatever the caller
 * already decided, which is what makes remote availability unable to add
 * capability: the list handed in is already the compiled ceiling, so a remote
 * `true` for a provider this binary cannot honour has nothing to re-add. That
 * asymmetry is the whole safety property — a toggle can only ever show less than
 * the build supports, never more, so it cannot surface a button that fails.
 *
 * Absent is deliberately identical to `true` rather than to `false`. The
 * collection is empty on day one, and reading absence as "off" would silently
 * remove every social button on first deploy.
 */
function narrowByRemoteAvailability<T extends { id: string }>(
  providers: readonly T[],
  remoteAvailability: PlatformProviderAvailability | undefined,
): readonly T[] {
  if (!remoteAvailability) {
    return providers;
  }
  return providers.filter(
    (provider) => remoteAvailability[provider.id as AuthProviderId] !== false,
  );
}

export function resolveAuthSocialProviders<T extends { id: string }>(
  providers: readonly T[],
  source: AccountDataSource,
  options?: {
    minipayRuntime?: boolean;
    nativeAppleEnabled?: boolean;
    nativeFacebookEnabled?: boolean;
    nativeGoogleEnabled?: boolean;
    nativeLineEnabled?: boolean;
    platform?: string;
    /**
     * The admin matrix row for THIS platform, already selected by the caller.
     *
     * A slice rather than the whole matrix because "which row applies" is not a
     * `Platform.OS` lookup: `miniapp` is a runtime condition, not an OS. The
     * caller owns that decision; this function owns what to do with the answer.
     *
     * Undefined means the fetch failed, timed out, or has not completed — and
     * the correct response to all three is to behave exactly as the build
     * behaved before this feature existed.
     */
    remoteAvailability?: PlatformProviderAvailability;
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
    return narrowByRemoteAvailability(
      sourceProviders,
      options?.remoteAvailability,
    );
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
    const compiled = providers.filter(
      (provider) => iosAllowed.get(provider.id) === true,
    );
    const remoteNarrowed = narrowByRemoteAvailability(
      compiled,
      options.remoteAvailability,
    );

    /*
     * The rail runs LAST, over the post-narrowing set, and this ordering is the
     * point of the whole precedence chain.
     *
     * `nativeAppleEnabled !== true` above catches a binary that cannot do Apple.
     * It cannot catch an admin — or a tampered response — that disables Apple
     * while leaving Google on, because that arrives through remote availability
     * after the compiled check has already passed. Narrowing would then hand back
     * Google standing alone, which is the exact state App Review rejected under
     * Guideline 4.8.
     *
     * Asking the shared contract rather than re-deriving "a third-party provider
     * with no Apple" keeps one definition of the rule on both sides of the wire,
     * so the API's 409 and this coercion can never drift apart.
     */
    const iosAvailability: PlatformProviderAvailability = Object.fromEntries(
      remoteNarrowed.map((provider) => [provider.id, true]),
    ) as PlatformProviderAvailability;
    if (violatesIosEquivalentLoginRule(iosAvailability)) {
      return [];
    }

    return remoteNarrowed
      .slice()
      .sort((a, b) => Number(b.id === "apple") - Number(a.id === "apple"));
  }

  // Android native sign-in is phone plus Google, and LINE when the native LINE
  // SDK probe is on. Telegram stays browser-only. Facebook is withdrawn: the
  // flow reached Firebase as a web-method credential and failed with
  // "[auth/unknown] Exception in HostFunction: Sign in with Facebook is
  // not supported via this method; the Facebook TOS dictate that you must use
  // the Facebook Android SDK for Facebook login." Rather than leave a button
  // that always fails, it is hidden until that path is proven end to end.
  //
  // `nativeFacebookEnabled` is intentionally NOT consulted: the native Meta SDK
  // seam in auth/nativeFacebookAuth.ts stays in place for a future re-enable,
  // but no environment configuration may surface the button before then.
  //
  // LINE is the opposite: the compiled ceiling includes it only when
  // `nativeLineEnabled` is true, so a binary without the SDK cannot grow a
  // LINE button from a remote toggle.
  return narrowByRemoteAvailability(
    sourceProviders.filter((provider) => {
      if (provider.id === "google") {
        return options.nativeGoogleEnabled === true;
      }
      if (provider.id === "line") {
        return options.nativeLineEnabled === true;
      }
      return false;
    }),
    options.remoteAvailability,
  );
}

export const PAYOUT_METHOD_TABS = ["promptpay", "bank", "crypto"] as const;
export type PayoutMethodTab = (typeof PAYOUT_METHOD_TABS)[number];

export function resolvePayoutMethodTabs(
  source: AccountDataSource,
  options: {
    minipayRuntime?: boolean;
    market?: string;
    /**
     * Live country registry. Without it a market outside the eight compiled
     * seeds has no known rails, so it is misread as stablecoin-only and the
     * member never sees the bank/PromptPay tab the server would accept
     * (#2185 Phase 1b). An empty array means "not loaded", not "no rails".
     */
    countries?: readonly CountryRecord[];
    /**
     * `isDappStoreBuild()` (src/config/dappStorePayouts.ts). REQUIRED, like
     * resolveSolanaWalletMode's channel, so no call site can forget it.
     */
    dappStore: boolean;
  },
): readonly PayoutMethodTab[] {
  // M1 (SEA expansion): non-TH markets are stablecoin-only at launch
  // (founder-locked 2026-08-16) — the crypto tab is their ONLY rail, on
  // every platform. Showing PromptPay/Thai-bank tabs to a VN/PH/LA user
  // would let them file a THB withdrawal to a Thai bank nobody can settle.
  // Local fiat rails arrive post-launch with the WithdrawMethod rail work.
  //
  // The market rule comes from `@gogocash/contracts`, which the server's intake
  // guard also calls, so the two cannot drift. An earlier version of this
  // comment claimed the server enforced its own market gate; it did not —
  // `withdraw-gate.ts` held only env kill switches, and that false assurance is
  // what let the client-side gap stand (#1906). The server check exists now and
  // is the real guarantee: installed old binaries still send bank withdrawals,
  // so this resolver is presentation, not enforcement.
  const registry =
    options?.countries && options.countries.length > 0
      ? options.countries
      : undefined;
  // #2998: the Solana dApp Store builds offer no EVM stablecoin rail on any
  // market. A crypto-only market (VN/PH/LA) therefore gets no tab at all, and
  // the screen shows its "not in this version" state instead of a form. Every
  // other channel takes the unchanged path below.
  if (options.dappStore) {
    return isStablecoinOnlyMarket(options.market, registry)
      ? []
      : PAYOUT_METHOD_TABS.filter((tab) => tab !== "crypto");
  }
  if (isStablecoinOnlyMarket(options?.market, registry)) {
    return PAYOUT_METHOD_TABS.filter((tab) => tab === "crypto");
  }
  if (isWeb3ExcludedFromMobileBackend(source) && !options?.minipayRuntime) {
    return PAYOUT_METHOD_TABS.filter((tab) => tab !== "crypto");
  }

  return PAYOUT_METHOD_TABS;
}
