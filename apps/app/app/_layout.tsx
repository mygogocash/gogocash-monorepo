import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider as NavThemeProvider,
} from "expo-router";

import { CanonicalWebHostRedirect } from "@mobile/auth/CanonicalWebHostRedirect";
import { redirectWebAliasToCanonicalHost } from "@mobile/auth/canonicalWebOrigin";
import { redirectLineAuthReturnToCallbackRoute } from "@mobile/auth/lineLogin";
import {
  startLineMiniAppAutoLogin,
  startLineMiniAppSessionKeepAlive,
} from "@mobile/auth/lineMiniApp";
import { startMiniPaySiweAutoLogin } from "@mobile/auth/minipaySiwe";
import { startReferralCapture } from "@mobile/auth/pendingReferral";
import { startTelegramMiniAppAutoLogin } from "@mobile/auth/telegramMiniApp";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerDesktopRouteChrome } from "@mobile/components/CustomerDesktopRouteChrome";
import { AppProviders } from "@mobile/providers/AppProviders";
import { startImageDownloadDeterrent } from "@mobile/security/imageDownloadDeterrent";
import { ThemedStatusBar, useThemeColors } from "@mobile/theme/ThemeProvider";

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

// MiniPay injects ethereum.isMiniPay. Trade a SIWE signature for a GoGoCash
// session so opening the app inside MiniPay lands signed in. No-op outside
// MiniPay; never clobbers an existing session.
void startMiniPaySiweAutoLogin();

// Invite links land as `/?referral_id=<userId>` (web) or a deep link (native).
// Stash the code before any auth surface mounts so the eventual signup can
// credit the referrer — until 2026-08-11 nothing read the parameter at all and
// every Firebase-path referral paid nobody. Never throws; no-op without a code.
startReferralCapture();

// Image download deterrent (founder request 2026-07-22): swallow right-click
// "Save image" + drag-to-save on every image. Moved out of an inline
// `public/index.html` <script> so the web CSP can drop `'unsafe-inline'` from
// script-src (#1264). No pre-hydration ordering constraint; no-op off web.
startImageDownloadDeterrent();

// Authenticated-only routes — the `requiresAuth: true` entries from
// `mobileParityRoutes` (src/navigation/routes.ts). Listed as expo-router screen
// names (path relative to app/, keeping `index` for directory index files).
// `/profile` itself is a tab and is guarded inside `(tabs)/_layout.tsx`.
const PROTECTED_SCREEN_NAMES = [
  "profile/info",
  "profile/mycashback",
  "profile/cf-phone",
  "profile/verify-phone",
  "profile/my-rating",
  "profile/offer",
  "withdraw/index",
  "withdraw/my-cashback",
  "method/index",
  "method/create",
  "favorite",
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

export default function RootLayout() {
  return (
    <AppProviders>
      <CanonicalWebHostRedirect />
      <ThemedStatusBar />
      <CustomerDesktopRouteChrome>
        <RootStack />
      </CustomerDesktopRouteChrome>
    </AppProviders>
  );
}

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
        // Theme the navigator scene background; otherwise React Navigation's default
        // light (#F2F2F2) shows through behind every screen in dark mode.
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      {/* Unauthenticated-only. Declared first → the fallback target for a denied
          protected route is `/login`. */}
      <Stack.Protected guard={!isAuthed}>
        <Stack.Screen name="login" />
        <Stack.Screen name="register" />
      </Stack.Protected>

      {/* Public home/tabs. Declared before the protected group so an authenticated
          user hitting the now-removed `/login` falls back to home, not a protected
          screen. */}
      <Stack.Screen name="(tabs)" />

      {/* Self-guarded in `app/wallet.tsx` (redirect to /login when logged out). */}
      <Stack.Screen name="wallet" />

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
