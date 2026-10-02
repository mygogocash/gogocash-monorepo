// Customer-feature rollout flags. Contract (mirrors EXPO_PUBLIC_ENABLE_GOTOTRACK
// in app.config.js): each surface ships ENABLED by default and ONLY the literal
// string "0" hides it, so an unset env can never regress existing builds.
// unlaunched surfaces pin `"0"` in eas.json / Dockerfile defaults; the web build must also declare
// each EXPO_PUBLIC_ENABLE_* as a build ARG in Dockerfile.web.railway or Metro
// never sees it (an omitted ARG = undefined = enabled — the beta GoGoPass leak).
// Exceptions that fail CLOSED (only the literal "1" enables): GoGoPass and its
// upsell moments; see each resolver.
//
// EXPO_PUBLIC_* vars are inlined into the JS bundle at build time, so a direct
// process.env read (the same pattern src/config/env.ts uses) is available to
// components at render time — no expo-constants extra plumbing needed.

import type { AppChromeFeatures } from "@gogocash/contracts";
import { Platform } from "react-native";

import {
  isDappStoreUpdateChannel,
  readNativeUpdateChannel,
} from "@mobile/config/distributionChannel";
import {
  getMobileUpdateChannel,
  isProductionUpdateChannel,
} from "@mobile/config/env";

function resolveFeatureEnabled(value: string | undefined): boolean {
  return value !== "0";
}

/**
 * GoGoPass (the /membership paywall, the More tile, the Me card and every
 * tier mark). Fail-CLOSED, an exception to this file's default-on contract
 * (brief section 9): the surface sells real subscriptions, so ONLY the literal
 * "1" shows it. An unset EAS env, an omitted Docker ARG or an `eas update`
 * from a shell without the variable keeps it hidden. production-gogopass and
 * staging-gogopass pin "1"; every other profile pins "0".
 */
export function resolveGoGoPassEnabled(value: string | undefined): boolean {
  return value === "1";
}

/**
 * The single GoGoPass gate (upsell, plan change and every screen go through
 * it). On the Solana dApp Store channels it is always off (#2995): GoGoPass
 * sells through Play Billing, which cannot work outside Play.
 */
export function isGoGoPassEnabled(): boolean {
  const enabled = resolveGoGoPassEnabled(process.env.EXPO_PUBLIC_ENABLE_GOGOPASS);
  return enabled && !isDappStoreUpdateChannel(readNativeUpdateChannel());
}

/**
 * GoGoPass upsell moments (brief section 2, slice B4): the withdrawal-fee row
 * and the Quest-award row, plus the member's waiver line item and Quest bonus
 * line. Fail-CLOSED, inverting this file's default-on contract: only the
 * literal "1" enables it, so an omitted Docker ARG or EAS env can never put an
 * upsell on a money screen. It also needs `isGoGoPassEnabled()`, the app-chrome
 * `feature.gogopass` gate and a server-admitted audience before anything shows.
 */
export function resolveGoGoPassUpsellEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isGoGoPassUpsellEnabled(): boolean {
  return resolveGoGoPassUpsellEnabled(
    process.env.EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL,
  );
}

/**
 * GoGoSpend (`/spend`). Launched fail-open. Chrome `feature.spend` is the
 * country gate; only the literal `"0"` hides the JS surface.
 */
export function resolveSpendEnabled(value: string | undefined): boolean {
  return resolveFeatureEnabled(value);
}

export function isSpendEnabled(): boolean {
  return resolveFeatureEnabled(process.env.EXPO_PUBLIC_ENABLE_SPEND);
}

export function resolveCreditScoreEnabled(value: string | undefined): boolean {
  return resolveFeatureEnabled(value);
}

export function isCreditScoreEnabled(): boolean {
  return resolveFeatureEnabled(process.env.EXPO_PUBLIC_ENABLE_CREDIT_SCORE);
}

/**
 * GoGoTrack is hidden on iOS. iOS has no detection and no activation entry
 * point: the detector is an AppState stub that never yields a foreground
 * package, so `GoGoTrackDetectionBanner` is unreachable; ActivityKit is deferred
 * in `GototrackLiveActivityModule`, so no prompt can fire; and nothing consumes
 * the local-notification tap. Shipping the surface anyway means an iOS customer
 * completes a permission checklist and waits for cashback that can never be
 * detected — worse than not offering it.
 *
 * NOT waiting on an Apple approval. Background app detection on iOS is
 * *rejected*, not pending: App Store guideline 4.10 forbids monetizing the
 * Screen Time APIs, 5.1.2(i) forbids conditioning cashback on enabling
 * tracking, and the Family Controls data is architecturally barred from leaving
 * the device. Do not file the entitlement request — see
 * docs/gototrack-ios-deviceactivity-spike.md for the full reasoning.
 *
 * This gate lifts when a *user-initiated* iOS entry point ships (share sheet,
 * in-app browser, or Safari extension) — the backend already matches merchants
 * from a URL, so that path needs no new API work. Until then iOS customers earn
 * through GoLink, which has no platform gate.
 *
 * `platformOS` is injected rather than read here so the decision stays pure and
 * assertable per platform; the `Platform.OS` read lives in `isGoGoTrackEnabled`.
 * It is REQUIRED on purpose — an optional parameter would let a new call site
 * silently re-expose the surface on iOS by forgetting it.
 */
export type GoGoTrackMode = "hidden" | "catalog" | "automatic";

/**
 * Production Android is intentionally a different capability from the
 * internal detector build. The store bundle keeps UsageStats and its
 * foreground service stripped, but can still expose the provider-backed
 * merchant catalog and route customers through manual GoGoLink attribution.
 */
export function resolveGoGoTrackMode(
  value: string | undefined,
  updateChannel: string | undefined,
  platformOS: string,
  catalogValue?: string,
): GoGoTrackMode {
  if (platformOS === "ios") {
    return "hidden";
  }

  if (isProductionUpdateChannel(updateChannel)) {
    return platformOS === "android" && catalogValue === "1"
      ? "catalog"
      : "hidden";
  }

  return resolveFeatureEnabled(value) ? "automatic" : "hidden";
}

export function resolveGoGoTrackEnabled(
  value: string | undefined,
  updateChannel: string | undefined,
  platformOS: string,
  catalogValue?: string,
): boolean {
  return (
    resolveGoGoTrackMode(value, updateChannel, platformOS, catalogValue) !==
    "hidden"
  );
}

export function getGoGoTrackMode(): GoGoTrackMode {
  return resolveGoGoTrackMode(
    process.env.EXPO_PUBLIC_ENABLE_GOTOTRACK,
    getMobileUpdateChannel(),
    Platform.OS,
    process.env.EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG,
  );
}

export function isGoGoTrackEnabled(): boolean {
  return getGoGoTrackMode() !== "hidden";
}

export function isGoGoTrackAutomaticDetectionEnabled(): boolean {
  return getGoGoTrackMode() === "automatic";
}

/**
 * Solana USDC withdraw surface (#2995; the UI lands in B3). Fail-CLOSED build
 * ceiling, an exception to this file's default-on contract: it is enabled only
 * on Android, with the literal flag "1", the literal cluster "devnet", and
 * either the dappstore-devnet channel or a __DEV__ client. Everything else,
 * including production-dappstore (v1 lists with Solana off), is hidden.
 *
 * The dev row is keyed on __DEV__, never on a channel: a dev client reports a
 * null channel. It still needs flag "1" and cluster "devnet", so a dev client
 * stays dark unless a developer opts in, and can never reach mainnet.
 *
 * Every field is REQUIRED for the same reason resolveGoGoTrackMode requires
 * platformOS: an optional one would let a new call site forget it.
 */
export type SolanaWalletMode = "enabled" | "hidden";

export function resolveSolanaWalletMode(input: {
  flag: string | undefined;
  cluster: string | undefined;
  updateChannel: string | undefined;
  isDev: boolean;
  platformOS: string;
}): SolanaWalletMode {
  const { flag, cluster, updateChannel, isDev, platformOS } = input;
  const allowedBuild = updateChannel === "dappstore-devnet" || isDev === true;
  return platformOS === "android" &&
    flag === "1" &&
    cluster === "devnet" &&
    allowedBuild
    ? "enabled"
    : "hidden";
}

export function getSolanaWalletMode(): SolanaWalletMode {
  return resolveSolanaWalletMode({
    flag: process.env.EXPO_PUBLIC_ENABLE_SOLANA_WALLET,
    cluster: process.env.EXPO_PUBLIC_SOLANA_CLUSTER,
    updateChannel: readNativeUpdateChannel(),
    isDev: typeof __DEV__ === "undefined" ? false : __DEV__,
    platformOS: Platform.OS,
  });
}

// #586 — Involve Commission Xtra shops on the Explore Shops directory. Same
// "only the literal '0' hides it" contract; eas.json pins "0" on the beta
// profile until the Involve Publisher API key (Shopee TH) is approved, so the
// surface stays dark by default. When on but the feed is empty/errors, the
// mapper yields no stores and the directory shows the existing offer path
// (REQ-APP-7 fallback) — never a blank rail.
export function resolveInvolveXtraShopsEnabled(
  value: string | undefined,
): boolean {
  return resolveFeatureEnabled(value);
}

export function isInvolveXtraShopsEnabled(): boolean {
  return resolveFeatureEnabled(
    process.env.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS,
  );
}

// ── GoLink 3-state rollout (2026-07) ────────────────────────────────────────
// Two env vars compose the mode:
//   EXPO_PUBLIC_ENABLE_GOLINK === "0"   -> "hidden"     (fully removed; wins over all)
//   EXPO_PUBLIC_GOLINK_COMING_SOON      -> "comingSoon" by DEFAULT; only "0" opts out
//   otherwise                           -> "enabled"    (fully clickable / live flow)
// Coming-soon fail-CLOSED by default. Launch = set EXPO_PUBLIC_GOLINK_COMING_SOON=0
// on each profile (eas.json beta/production + Railway app-web build var).
export type GoLinkMode = "hidden" | "comingSoon" | "enabled";

// Mirrors the "only the literal '0' flips it" contract above, but INVERTED: this
// flag defaults ON (coming-soon), so an unset env can never accidentally ship the
// live flow before launch — only an explicit "0" opts out into "enabled".
export function isGoLinkComingSoon(): boolean {
  return process.env.EXPO_PUBLIC_GOLINK_COMING_SOON !== "0";
}

export function resolveGoLinkMode(): GoLinkMode {
  if (process.env.EXPO_PUBLIC_ENABLE_GOLINK === "0") {
    return "hidden";
  }
  return isGoLinkComingSoon() ? "comingSoon" : "enabled";
}

// "Enabled" now means the mode is FULLY clickable (live flow) — NOT merely
// "not hidden". Callers gating the live GoLink flow use this; surfaces that must
// stay visible-but-disabled read resolveGoLinkMode() instead.
export function isGoLinkEnabled(): boolean {
  return resolveGoLinkMode() === "enabled";
}

// #2587 slice 1 — GoGoLink asks the API for the brand/offer decision
// (`POST /golink/preview` with `resolve: true`) instead of deciding on the
// client. Fail-CLOSED: only the literal "1" turns it on, so an omitted EAS env
// entry or Docker ARG keeps today's client resolver. When on, any server error
// or a response without a decision still falls back to the client resolver.
export function resolveGoLinkServerResolverEnabled(
  value: string | undefined,
): boolean {
  return value === "1";
}

export function isGoLinkServerResolverEnabled(): boolean {
  return resolveGoLinkServerResolverEnabled(
    process.env.EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER,
  );
}

// ── #1861 slice 2: missing-order evidence upload (client half) ──────────────
// EXPO_PUBLIC_MISSING_ORDER_EVIDENCE gates whether the claim form's receipt
// picker reaches the live backend. Like GoLink coming-soon above, this INVERTS
// the file's default-on contract, and for the same class of reason: a
// member-facing UPLOAD surface must never appear because a Dockerfile ARG was
// omitted (an unset env must fail CLOSED, not open) — only the literal "1"
// opens it. The server keeps its own flag on POST /offer/saveMissingOrder, so
// even a mis-set client is fenced by the backstop.
//
// `platformOS` is INJECTED, not read here, on the GoGoTrack precedent: the
// decision stays pure and assertable per platform, and the REQUIRED parameter
// stops a new call site silently re-exposing the surface on native by
// forgetting it. Web-only because the web picker ships today; the native
// picker is a separate store-build slice (#1861 slice 3+).
export function resolveMissingOrderEvidenceUploadEnabled(
  value: string | undefined,
  platformOS: string,
): boolean {
  return value === "1" && platformOS === "web";
}

export function isMissingOrderEvidenceUploadEnabled(): boolean {
  return resolveMissingOrderEvidenceUploadEnabled(
    process.env.EXPO_PUBLIC_MISSING_ORDER_EVIDENCE,
    Platform.OS,
  );
}

// ── Biometric unlock (#1870) ────────────────────────────────────────────────
// Inverts the file's default-ON contract: ONLY the literal "1" enables it.
//
// The default-ON rule exists so an omitted `ARG` in Dockerfile.web.railway
// cannot hide a surface that already shipped — the GoGoPass beta leak. Here the
// failure mode runs the other way. An omitted var would put a biometric gate
// over a money-path credential on every customer's device, and the behaviours
// that decide whether that is safe (a prompt actually appearing on read, key
// invalidation after re-enrolment, delete-requires-auth) are only observable on
// physical hardware, which CI cannot exercise. A keychain ACL that can strand a
// refresh token permanently has to fail closed.
//
// Enabling also needs a store build, never an OTA update: the Info.plist
// NSFaceIDUsageDescription and the Android backup rules are both written at
// prebuild by the expo-secure-store config plugin.
export function isBiometricUnlockEnabled(): boolean {
  return process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK === "1";
}

// ── Launch V2 (first-run intro + member launch overlay) ──────────────────────
// Fail-closed, owner decision 4 (2026-09-27): ONLY the literal "1" mounts the
// launch overlay, the same inverted contract as biometric unlock above. A new
// launch is the first thing every user sees, so an omitted Docker ARG or EAS
// env entry must never put it in front of production. eas.json turns it on for
// `development` and `preview` and pins "0" on every store profile. Web is off
// regardless in v1 (the overlay checks the platform). EXPO_PUBLIC_* is inlined
// at bundle time: flipping it needs a new OTA publish, not a runtime toggle —
// the PostHog `launch-v2` flag is the runtime kill switch for returning users.
export function resolveLaunchV2Enabled(value: string | undefined): boolean {
  return value === "1";
}

export function isLaunchV2Enabled(): boolean {
  return resolveLaunchV2Enabled(process.env.EXPO_PUBLIC_ENABLE_LAUNCH_V2);
}

/**
 * GoGoCompare shop cards (not the retired `/compare` page). Fail-open like Spend:
 * only the literal `"0"` hides the JS. Country chrome and admin product-access
 * decide who sees the shop cards. COMPARE_ENABLED remains the API emergency brake.
 */
export function resolveCompareEnabled(value: string | undefined): boolean {
  return resolveFeatureEnabled(value);
}

export function isCompareEnabled(): boolean {
  return resolveFeatureEnabled(process.env.EXPO_PUBLIC_ENABLE_COMPARE);
}

// ── WebMCP site tools (customer web) ────────────────────────────────────────
// Fail-closed: ONLY the literal "1" registers document.modelContext tools.
// An omitted Docker ARG must not expose agent actions on a money-adjacent
// surface. Native no-ops even when the flag is on — WebMCP is a document API.
export function resolveWebMcpEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isWebMcpEnabled(): boolean {
  return resolveWebMcpEnabled(process.env.EXPO_PUBLIC_ENABLE_WEBMCP);
}

// ── GoGoQuest Sponsor MVP-E (Quest-board Sponsored cards) ───────────────────
// Fail-closed: ONLY the literal "1" shows SponsoredMission cards on the Quest
// board (product flag sponsor_mvp_e_enabled). Unlaunched money-adjacent surface
// — an omitted ARG must not expose sponsored taps. Homepage Sponsored CTA stays
// out of scope (#2465 / #2466).
export function resolveSponsorMvpEEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isSponsorMvpEEnabled(): boolean {
  return resolveSponsorMvpEEnabled(
    process.env.EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E,
  );
}

// ── Sponsor kill-all (#2466) ────────────────────────────────────────────────
// Fail-closed activation: ONLY literal "1" kills Sponsored cards. Unset means
// not killed. Product flag sponsor_kill_all. Homepage Sponsored CTA stays off.
export function resolveSponsorKillAllEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isSponsorKillAllEnabled(): boolean {
  return resolveSponsorKillAllEnabled(
    process.env.EXPO_PUBLIC_ENABLE_SPONSOR_KILL_ALL,
  );
}

/** Product flag sponsor_homepage_cta — MVP hard-off. */
export function isSponsorHomepageCtaEnabled(): boolean {
  return false;
}

// ── Push notifications (device registration) ────────────────────────────────
// Fail-closed like WebMCP above, and INVERTING this file's default-ON contract,
// because the failure mode runs the other way round. The default-ON rule exists
// so an omitted Docker ARG cannot hide a surface that already shipped. Here an
// omitted var would make the app ask every customer for the OS notification
// permission — a one-shot prompt that, once denied, cannot be re-asked from
// inside the app on either platform. A permission we can only burn once has to
// fail closed: ONLY the literal "1" enables it, and unset means disabled.
//
// This flag gates ASKING and REGISTERING, not sending. The server keeps its own
// kill switch and `NotificationPreference.push_enabled` is the member's opt-in,
// so all three must be on before anything is delivered.
export function resolvePushNotificationsEnabled(
  value: string | undefined,
): boolean {
  return value === "1";
}

export function isPushNotificationsEnabled(): boolean {
  return resolvePushNotificationsEnabled(
    process.env.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS,
  );
}

// ── In-app chat: the Message module's Messages tab + support thread ────────
// Fail-closed like push above (in-app support chat plan, D-16): ONLY the
// literal "1" turns a surface on, and unset means off, so a build that omits
// the var ships the module as "Activity" with Promos | Activity.
//
// `EXPO_PUBLIC_ENABLE_CHAT_HUB` gates the Messages tab (and with it the bar's
// "Message" name), the "GoGoCash updates" feed (`/wallet/updates`) and the
// Message-tab unread badge. `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT` gates the
// support thread row and its entries. Each also needs its per-market chrome
// slot (`feature.chat` / `feature.support_chat`) and the API flag, so the
// build flag is a ceiling, never the only switch.
export function resolveChatFlagEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isChatHubEnabled(): boolean {
  return resolveChatFlagEnabled(process.env.EXPO_PUBLIC_ENABLE_CHAT_HUB);
}

export function isSupportChatEnabled(): boolean {
  return resolveChatFlagEnabled(process.env.EXPO_PUBLIC_ENABLE_SUPPORT_CHAT);
}

// ── iOS Live Activity (click-out session card) ──────────────────────────────
// Fail-closed like push notifications above, INVERTING this file's default-ON
// contract, for three compounding reasons:
//
//   1. Unlaunched, and native-only. The widget extension ships in the binary,
//      so this cannot be walked back over the air (`runtimeVersion.policy:
//      "appVersion"`) — an omitted var must not light it up.
//   2. It paints a SYSTEM surface (Lock Screen / Dynamic Island) on every
//      affiliate click-out, i.e. the money path. The blast radius of a
//      mistakenly-enabled build is every earning journey, on other people's
//      lock screens.
//   3. Live Activities are a notification-class permission. Burning it wrongly
//      trains customers to refuse the surface for good.
//
// `platformOS` is REQUIRED, not optional, for the reason spelled out on
// `resolveGoGoTrackMode`: an optional parameter lets a new call site silently
// re-expose the surface by forgetting it. The `Platform.OS` read lives in
// `isIosLiveActivityEnabled` so the decision itself stays pure and assertable
// per platform.
//
// This gates STARTING an activity, not the extension's existence. The target is
// compiled into every iOS build regardless; with the flag off nothing ever
// calls `start()`, so no card is created.
export function resolveIosLiveActivityEnabled(
  value: string | undefined,
  platformOS: string,
): boolean {
  if (platformOS !== "ios") {
    return false;
  }

  return value === "1";
}

export function isIosLiveActivityEnabled(): boolean {
  return resolveIosLiveActivityEnabled(
    process.env.EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY,
    Platform.OS,
  );
}

/**
 * Rewarded video ads (#2306 / #2311). Fail-open like GoGoPass: only the
 * literal `"0"` hides the JS surface. Unlaunched — pin `"0"` on every EAS
 * profile and `ARG …=0` in both web Dockerfiles until a dedicated dogfood
 * profile turns it on. AdMob has no web SDK; a leaked enable on hosted web
 * would mount a dead surface (the beta GoGoPass leak class).
 */
export function resolveRewardedAdsEnabled(value: string | undefined): boolean {
  return resolveFeatureEnabled(value);
}

export function isRewardedAdsEnabled(): boolean {
  return resolveFeatureEnabled(process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS);
}

// ── v2 Home engagement (docs/superpowers/plans/2026-09-27-v2-engagement.md) ──
// Daily Rewards, More from GoGoCash, Flash Sale and the Floating widget. All
// four are fail-CLOSED, INVERTING this file's default-ON contract: ONLY the
// literal "1" enables a surface, and unset means off. The default-ON rule
// protects surfaces that already shipped; these have not. An omitted EAS env
// entry or Docker ARG must never put an unlaunched points or fee-coupon surface
// in front of members (the beta GoGoPass leak, in reverse).
//
// These are the BUILD-TIME ceiling only. EXPO_PUBLIC_* values are inlined when
// the bundle is built, so flipping one needs a new bundle (OTA is enough; no
// native change). The runtime brakes are the per-request server kill switches
// (DAILY_CHECKIN_ENABLED, HOME_FEED_ENABLED, FLASH_SALE_ENABLED,
// FLOATING_WIDGET_ENABLED), so rollback never depends on a client build.
// Every flag is pinned "0" in eas.json and declared `ARG …=0` in both web
// Dockerfiles so Metro can see it at all.

/** Daily Rewards 7-day check-in card in the v2 `quest_promo` slot. */
export function resolveDailyCheckinEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isDailyCheckinEnabled(): boolean {
  return resolveDailyCheckinEnabled(
    process.env.EXPO_PUBLIC_ENABLE_DAILY_CHECKIN,
  );
}

/** "More from GoGoCash" two-column promotion feed at the bottom of v2 Home. */
export function resolveHomeMoreFeedEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isHomeMoreFeedEnabled(): boolean {
  return resolveHomeMoreFeedEnabled(
    process.env.EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED,
  );
}

/** Flash Sale bar pinned above the v2 tab bar, and the `/flash-sale` page. */
export function resolveFlashSaleEnabled(value: string | undefined): boolean {
  return value === "1";
}

export function isFlashSaleEnabled(): boolean {
  return resolveFlashSaleEnabled(process.env.EXPO_PUBLIC_ENABLE_FLASH_SALE);
}

/** Admin-configured draggable Floating widget on v2 Home. */
export function resolveFloatingWidgetEnabled(
  value: string | undefined,
): boolean {
  return value === "1";
}

export function isFloatingWidgetEnabled(): boolean {
  return resolveFloatingWidgetEnabled(
    process.env.EXPO_PUBLIC_ENABLE_FLOATING_WIDGET,
  );
}

// Which profile menu hrefs are hidden by which flag. Shared by ALL
// profileHubMenuItems consumers (profile hub, desktop rail, account popover) so
// no menu surface can be missed when a flag flips.
type ProfileChromeGate = keyof Pick<
  AppChromeFeatures,
  | "gogopass"
  | "gototrack"
  | "credit_score"
  | "missing_order"
  | "spend"
  | "compare"
>;

const PROFILE_MENU_FEATURE_GATES: ReadonlyArray<{
  href: string;
  enabled: () => boolean;
  chrome?: ProfileChromeGate;
}> = [
  { href: "/membership", enabled: isGoGoPassEnabled, chrome: "gogopass" },
  { href: "/gototrack", enabled: isGoGoTrackEnabled, chrome: "gototrack" },
  // "My Rating Score" lives in profileHubSubNavItems (the Profile accordion),
  // not the top-level menu — filterHiddenProfileMenuItems is generic over
  // { href } so the same gate list covers both arrays.
  {
    href: "/credit-score",
    enabled: isCreditScoreEnabled,
    chrome: "credit_score",
  },
  {
    href: "/missing-orders",
    enabled: () => true,
    chrome: "missing_order",
  },
  { href: "/spend", enabled: isSpendEnabled, chrome: "spend" },
];

export type ProfileProductAccessGate = {
  spend: boolean;
  compare: boolean;
};

export function filterHiddenProfileMenuItems<
  T extends { readonly href: string },
>(
  items: readonly T[],
  chrome?: Pick<AppChromeFeatures, ProfileChromeGate>,
  access?: ProfileProductAccessGate,
): readonly T[] {
  return items.filter((item) => {
    const gate = PROFILE_MENU_FEATURE_GATES.find((g) => g.href === item.href);
    if (!gate) return true;
    if (!gate.enabled()) return false;
    if (gate.chrome && chrome?.[gate.chrome] === "hidden") return false;
    if (gate.chrome === "spend" || gate.chrome === "compare") {
      if (chrome?.[gate.chrome] !== "live") return false;
      if (access?.[gate.chrome] !== true) return false;
    }
    return true;
  });
}

/**
 * @deprecated use filterHiddenProfileMenuItems — retained so any straggler
 * import keeps compiling; delegates to the unified filter.
 */
export const filterGoGoPassMenuItems = filterHiddenProfileMenuItems;

/**
 * Drops the GoGoLink (/golink) tab from the mobile bottom nav ONLY when hidden.
 * In "comingSoon" mode the tab STAYS (rendered disabled/badged by the nav
 * components) so the surface is visible but non-clickable.
 */
export function filterHiddenBottomNavItems<T extends { readonly href: string }>(
  items: readonly T[],
): readonly T[] {
  return resolveGoLinkMode() === "hidden"
    ? items.filter((item) => item.href !== "/golink")
    : items;
}
