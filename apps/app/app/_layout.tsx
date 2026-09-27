import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider as NavThemeProvider,
} from "expo-router";
import { Observe, ObserveRoot } from "expo-observe";

import { CanonicalWebHostRedirect } from "@mobile/auth/CanonicalWebHostRedirect";
import { redirectWebAliasToCanonicalHost } from "@mobile/auth/canonicalWebOrigin";
import { redirectLineAuthReturnToCallbackRoute } from "@mobile/auth/lineLogin";
import {
  lockLineMiniAppViewport,
  startLineMiniAppAutoLogin,
  startLineMiniAppSessionKeepAlive,
} from "@mobile/auth/lineMiniApp";
import { startMiniPaySiweAutoLogin } from "@mobile/auth/minipaySiwe";
import { trackReferralInviteLanded } from "@mobile/analytics/events";
import {
  setReferralLandAnalytics,
  setReferralLandRecorder,
  startReferralCapture,
} from "@mobile/auth/pendingReferral";
import { reportReferralLinkOpen } from "@mobile/auth/referralLinkOpen";
import { getMobileEnv } from "@mobile/config/env";
import { startTelegramMiniAppAutoLogin } from "@mobile/auth/telegramMiniApp";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerDesktopRouteChrome } from "@mobile/components/CustomerDesktopRouteChrome";
import { AppProviders } from "@mobile/providers/AppProviders";
import { startImageDownloadDeterrent } from "@mobile/security/imageDownloadDeterrent";
import { ThemedStatusBar, useThemeColors } from "@mobile/theme/ThemeProvider";
import { WebMcpRoot } from "@mobile/webmcp/WebMcpRoot";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";

// Alias hosts share this service but not provider registration/localStorage
// with the app host. Canonicalize before auth UI or SDK initialization.
redirectWebAliasToCanonicalHost();

// LINE often returns to the LIFF Endpoint URL (`/`) with OAuth params instead
// of our `/auth/line-callback` handoff — capture + re-route before the shell
// treats it as a normal home visit.
redirectLineAuthReturnToCallbackRoute();

// Telegram Mini App launches carry signed initData in the URL fragment. Trade it
// for a GoGoCash session so opening the app from the bot lands signed in instead
// of on the auth screen. No-op (and never throws) outside a Mini App launch; the
// session store notifies the auth guard, so no reload is needed.
void startTelegramMiniAppAutoLogin();

// LINE Mini App launches already carry a LIFF session. Trade it for a backend
// session so opening from LINE lands signed in — and keep doing so on refocus, so
// the deliberately short-lived JWT never surfaces as a "session timeout". No-op
// (and never throws) outside the LINE in-app browser.
void startLineMiniAppAutoLogin();
startLineMiniAppSessionKeepAlive();
lockLineMiniAppViewport();

// MiniPay injects ethereum.isMiniPay. Trade a SIWE signature for a GoGoCash
// session so opening the app inside MiniPay lands signed in. No-op outside
// MiniPay; never clobbers an existing session.
void startMiniPaySiweAutoLogin();

// Invite links land as `/?referral_id=<userId>` (web) or a deep link (native).
// Stash the code before any auth surface mounts so the eventual signup can
// credit the referrer — until 2026-08-11 nothing read the parameter at all and
// every Firebase-path referral paid nobody. Never throws; no-op without a code.
setReferralLandAnalytics((input) => {
  trackReferralInviteLanded(null, { linkShape: input.linkShape });
});
// Our own durable record of the same moment (#2739). Separate from the
// analytics hook above because this one carries the code — it exists to be
// joined to a later signup — while the event deliberately never does (#2248).
setReferralLandRecorder((input) => {
  // `getMobileEnv()` runs validateMobileEnv() and can throw. `startReferralCapture()`
  // below fires this at MODULE SCOPE, before the first render, where a throw is an
  // unrecoverable white screen — the same hazard the Observe config warns about a
  // few lines down. Guarded rather than reading the raw variable, so native builds
  // configured through `expo.extra` still resolve an apiUrl; a lost funnel row is
  // never worth a blank app.
  let apiUrl: string | null = null;
  try {
    apiUrl = getMobileEnv().apiUrl;
  } catch {
    return;
  }
  reportReferralLinkOpen({
    apiUrl,
    linkShape: input.linkShape,
    value: input.value,
  });
});
startReferralCapture();

// Image download deterrent (founder request 2026-07-22): swallow right-click
// "Save image" + drag-to-save on every image. Moved out of an inline
// `public/index.html` <script> so the web CSP can drop `'unsafe-inline'` from
// script-src (#1264). No pre-hydration ordering constraint; no-op off web.
startImageDownloadDeterrent();

// EAS Observe (performance + stability metrics). MUST run at module scope: the
// expo-router integration snapshots this config when ObserveRoot's provider first
// renders and throws outright if the flag flips after mount ("Router integration
// was enabled after application mounted"). Module scope in this file is the last
// moment before `ObserveRoot.wrap(RootLayout)` below mounts. No-ops on web, where
// the module is a registerWebModule stub, so the web export is unaffected.
//
// Enabling the router integration upgrades the metrics from app-startup-only to
// per-route `cold_ttr` / `warm_ttr` / `tti`.
//
// `filteredParams` drops these keys from the exported route params AND suppresses
// the URL entirely whenever one of them is present. Every module-scope handoff
// above lands a secret on a real route as a query param — LINE returns OAuth
// `code`/`state` to `/`, Telegram carries signed `tgWebAppData`, invite links carry
// `referral_id` (a user id) — so none of them may reach the metrics pipeline.
// Support chat links carry `context` (a claim or withdrawal id) and `src` (a
// raw entry string until the screen maps it; in-app support chat plan §15).
// Listing a key that never appears on a route costs nothing, so the list is
// deliberately generous.
Observe.configure({
  // Without this, `environment` defaults to NODE_ENV — which is "production" in
  // EVERY release build, so staging and preview metrics would land in the same
  // bucket as real production traffic. EXPO_PUBLIC_APP_ENV is inlined by Metro at
  // build time; read it directly rather than via getMobileEnv(), which runs
  // validateMobileEnv() and can throw — not worth the risk at module scope, before
  // the first render, where a throw is an unrecoverable white screen.
  environment: process.env.EXPO_PUBLIC_APP_ENV?.trim() || "development",
  integrations: {
    "expo-router": {
      filteredParams: [
        "access_token",
        "callbackUrl",
        "code",
        "context",
        "email",
        "id_token",
        "liff.state",
        "phone",
        "referral_id",
        "refresh_token",
        "src",
        "state",
        "tgWebAppData",
        "token",
      ],
    },
  },
});

// Authenticated-only routes — the `requiresAuth: true` entries from
// `mobileParityRoutes` (src/navigation/routes.ts). Listed as expo-router screen
// names (path relative to app/, keeping `index` for directory index files).
// `/profile` itself is a tab and is guarded inside `(tabs)/_layout.tsx`.
const PROTECTED_SCREEN_NAMES = [
  "profile/info",
  "profile/mycashback",
  "profile/cf-phone",
  "profile/verify-phone",
  "profile/link-email",
  "profile/my-rating",
  "profile/offer",
  "wallet/coupons",
  "activity",
  "withdraw/index",
  "withdraw/my-cashback",
  "method/index",
  "method/create",
  "referral",
  "billing",
  "catalog/cart",
  "catalog/orders",
  "commerce/checkout/success",
  "commerce/checkout/cancel",
  "subscription",
  "pricing",
  "membership",
  "credit-score",
  "missing-orders",
  "missing-invite",
  "spend",
  "age-verification",
  "language",
  "quest/history",
  "gototrack/index",
  "gototrack/onboarding",
  "gototrack/permissions",
  "gototrack/timeline",
  "gototrack/settings",
  "gototrack/recovery",
  "gototrack/merchant/[id]",
] as const;

function RootLayout() {
  return (
    <AppProviders>
      <CanonicalWebHostRedirect />
      <ThemedStatusBar />
      <WebMcpRoot />
      <CustomerDesktopRouteChrome>
        <RootStack />
      </CustomerDesktopRouteChrome>
    </AppProviders>
  );
}

// `ObserveRoot.wrap` mounts AppMetricsRoot + the router-integration provider ABOVE
// AppProviders, so Time to First Render is measured from the real JS entry rather
// than from after the font/session bootstrap gate inside AppProviders.
export default ObserveRoot.wrap(RootLayout);

/**
 * Root navigator with expo-router native route protection.
 *
 * `Stack.Protected` removes guarded screens from the navigator (instead of
 * unmounting the whole `<Stack>` mid-navigation, which would collapse
 * protected-route taps back to home).
 * When a guard denies access, expo-router falls back to the FIRST AVAILABLE
 * screen in declaration order — so `login` is declared first to make
 * unauthenticated access to a protected route land on `/login`, and `(tabs)`
 * is declared next so an authenticated user hitting `/login` (now removed)
 * falls back to home.
 *
 * `isAuthed` is synchronous-correct on web (localStorage) via
 * `useAuthGuardSession`, and `AppProviders` gates this subtree behind the
 * one-time session bootstrap, so the guard is correct the moment the Stack mounts.
 */
function RootStack() {
  const { isAuthed } = useAuthGuardSession();
  const colors = useThemeColors();
  const shellVariant = useCustomerShellVariant();
  const reducedMotion = useReducedMotion();
  /*
   * Stack motion. Every screen gets the platform push unless Reduce Motion is
   * on. Under v2 the menu roots — Home and Me inside (tabs), Deals, Activity
   * and guest sign-in — swap instantly instead: the bottom bar carries the
   * motion (its marker slides), and a page animation on top would spend the
   * 500ms menu-switch budget. Everything else on this stack (shop detail,
   * category, withdraw, legal, services…) keeps its push so depth still reads
   * as depth. In legacy both values resolve to the same preset. Reduce Motion
   * turns stack pushes off in BOTH variants (the committed build still pushed
   * under Reduce Motion); that is the app-wide motion rule — every animation
   * honours the setting — not a v2-only change.
   */
  const stackAnimation = reducedMotion ? "none" : "default";
  const menuRootScreenOptions = {
    animation: shellVariant === "v2" || reducedMotion ? "none" : "default",
  } as const;

  // React Navigation paints the scene background from its theme (DefaultTheme is the
  // light #F2F2F2). Feed it our resolved palette so every screen's backdrop follows
  // the customer's appearance setting, not just our own View backgrounds.
  const baseNavTheme = colors.isDark ? DarkTheme : DefaultTheme;
  const navTheme = {
    ...baseNavTheme,
    colors: {
      ...baseNavTheme.colors,
      background: colors.background,
      card: colors.card,
      text: colors.ink,
      border: colors.border,
      primary: colors.primary,
    },
  };

  return (
    <NavThemeProvider value={navTheme}>
    <Stack
      screenOptions={{
        headerShown: false,
        // Non-menu routes push; menu roots override this per screen below.
        animation: stackAnimation,
        // Theme the navigator scene background; otherwise React Navigation's default
        // light (#F2F2F2) shows through behind every screen in dark mode.
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      {/* Unauthenticated-only. Declared first → the fallback target for a denied
          protected route is `/login`. */}
      <Stack.Protected guard={!isAuthed}>
        <Stack.Screen name="login" options={menuRootScreenOptions} />
        <Stack.Screen name="register" />
      </Stack.Protected>

      {/* Public home/tabs. Declared before the protected group so an authenticated
          user hitting the now-removed `/login` falls back to home, not a protected
          screen. */}
      <Stack.Screen name="(tabs)" options={menuRootScreenOptions} />

      {/* Self-guarded in `app/wallet.tsx` / `app/favorite.tsx` (redirect to
          /login?callbackUrl=… when logged out). Kept out of Stack.Protected so
          a bottom-nav tap during native hydrate is not dropped to bare /login. */}
      <Stack.Screen name="wallet" options={menuRootScreenOptions} />
      <Stack.Screen name="favorite" />

      {/* Deals is a v2 menu root on this stack (not a tab), so it is declared
          only to carry the instant menu swap. */}
      <Stack.Screen name="coupons" options={menuRootScreenOptions} />

      {/* First-launch onboarding. Unguarded on purpose: its audience has no
          account yet. Only the Home tab redirects here (useOnboardingGate), so
          deep links, referral launches and every other route never meet it. */}
      <Stack.Screen name="onboarding" />

      {/* GoGoLink is a sheet that happens to have a URL. As a <Modal> inside the
          dock it overlaid whatever page you were on; as an ordinary route it
          would paint an opaque scene and the sheet would sit on flat grey.
          `transparentModal` keeps the screen underneath mounted and visible, so
          the composition survives the move while the URL and the back gesture
          start working. The transparent contentStyle is load-bearing: the
          navigator's own background (set above for dark mode) would otherwise
          repaint the grey this is here to remove. */}
      <Stack.Screen
        name="golink"
        options={{
          animation: "fade",
          contentStyle: { backgroundColor: "transparent" },
          presentation: "transparentModal",
        }}
      />

      {/* Authenticated-only routes. */}
      <Stack.Protected guard={isAuthed}>
        {PROTECTED_SCREEN_NAMES.map((name) => (
          <Stack.Screen key={name} name={name} />
        ))}
      </Stack.Protected>
    </Stack>
    </NavThemeProvider>
  );
}
