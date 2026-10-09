import {
  CustomerShellProvider,
  useCustomerShellLaunchHold,
} from "@mobile/navigation/CustomerShellProvider";
import { loadAsync, useFonts } from "expo-font";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PropsWithChildren, useEffect, useMemo } from "react";
import { Platform } from "react-native";
import {
  SafeAreaProvider,
  initialWindowMetrics,
} from "react-native-safe-area-context";

import { createSessionQueryCacheBridge } from "@mobile/account/sessionQueryCacheBridge";
import { AnalyticsIdentityBridge } from "@mobile/analytics/AnalyticsIdentityBridge";
import {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import { createPostHogClient } from "@mobile/analytics/createPostHogClient";
import { createGA4Adapter } from "@mobile/analytics/destinations/ga4";
import {
  configureGtagMeasurement,
  ensureGtagLoaded,
  updateGtagAnalyticsConsent,
} from "@mobile/analytics/destinations/gtagLoader";
import { PostHogRoot } from "@mobile/analytics/PostHogRoot";
import { RouteAnalyticsTracker } from "@mobile/analytics/RouteAnalyticsTracker";
import { SessionReplayGate } from "@mobile/analytics/SessionReplayGate";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { AppLaunchScreen } from "@mobile/components/AppLaunchScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { isLaunchV2Enabled } from "@mobile/config/featureFlags";
import {
  LaunchOverlay,
  preloadLaunchIntro,
  useLaunchIntro,
} from "@mobile/launch/LaunchOverlay";
import {
  readLaunchRemoteFlag,
  startLaunchRemoteFlagSync,
} from "@mobile/launch/launchSignals";
import { primeLaunchOverlay } from "@mobile/launch/launchStore";
import {
  getObservabilityConfig,
  initObservability,
} from "@mobile/observability/client";
import {
  initConsentStoreAsync,
  useConsentStore,
} from "@mobile/pdpa/consentStore";
import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { GoGoTrackBackgroundPromptBridge } from "@mobile/gototrack/GoGoTrackBackgroundPromptBridge";
import { DeepLinkReplay } from "@mobile/navigation/DeepLinkReplay";
import { subscribeEarlyDeepLinkCapture } from "@mobile/navigation/pendingDeepLink";
import { AccountResourceWarmup } from "@mobile/providers/AccountResourceWarmup";
import { AppLifecycleTracker } from "@mobile/analytics/AppLifecycleTracker";
import { ClickoutLiveActivityLifecycle } from "@mobile/liveactivity/ClickoutLiveActivityLifecycle";
import { FirstClickOutPushPrompt } from "@mobile/push/v2/PushPrePromptSheet";
import { PublicCatalogRefetchOnFocus } from "@mobile/providers/PublicCatalogRefetchOnFocus";
import { customerQueryDefaults } from "@mobile/query/queryDefaults";
import { PrivacyScreenGuard } from "@mobile/security/PrivacyScreenGuard";
import { loadDesignMixLightFont } from "@mobile/design/designMixFonts";
import { isDesignMixTextRulesOn } from "@mobile/design/designMixType";
import { designMixOnlyFonts, gogoCashRuntimeFonts } from "@mobile/theme/appFonts";
import { areLaunchFontsReady } from "@mobile/theme/fontLaunchGate";
import { NavDensityProvider } from "@mobile/navigation/NavDensityProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { useOtaUpdateOnLaunch } from "@mobile/updates/useOtaUpdateOnLaunch";
import { LegalReacceptanceGate } from "@mobile/legal/LegalReacceptanceGate";
import { ConsentAccountLinkBridge } from "@mobile/pdpa/ConsentAccountLinkBridge";
import { PushNotificationBridge } from "@mobile/push/PushNotificationBridge";
import { PushSubscriptionChangeBridge } from "@mobile/push/PushSubscriptionChangeBridge";

// Subscribe at module scope — the earliest JS moment — so a deep link that
// arrives while the bootstrap gate below still withholds the router Stack is
// buffered instead of dropped (DeepLinkReplay replays it once the Stack mounts).
subscribeEarlyDeepLinkCapture();
// Same earliest moment: claim the launch for the Launch V2 overlay before any
// routed screen can render, so first-load entrances wait for its reveal.
const launchV2Expected = isLaunchV2Enabled() && Platform.OS !== "web";
primeLaunchOverlay(launchV2Expected);
if (launchV2Expected) {
  // Variant A (the first-run intro) loads lazily, only in a build that can
  // show it: with the flag off its module graph is never evaluated. The
  // overlay's decision waits for it inside the 700 ms window.
  void preloadLaunchIntro(async () =>
    (await import("@mobile/launch/intro/IntroLaunch")).IntroLaunch,
  );
  // The remote `launch-v2` kill switch: start the device read of the value the
  // last flags load persisted, and persist the live value on every flags load
  // from now on (no PostHog client exists yet; it applies from next launch).
  void readLaunchRemoteFlag();
  startLaunchRemoteFlagSync();
}

export function AppProviders({ children }: PropsWithChildren) {
  useOtaUpdateOnLaunch();
  const [fontsLoaded, fontError] = useFonts(gogoCashRuntimeFonts);
  useEffect(() => {
    // Local design mix only, never in release builds: DM Sans Light for its grey helper lines.
    if (!isDesignMixTextRulesOn()) return;
    void loadDesignMixLightFont({
      doc: Platform.OS === "web" ? document : undefined,
      load: () => loadAsync(designMixOnlyFonts),
      warn: console.warn,
    });
  }, []);
  const { isAuthed, ready: sessionReady } = useAuthGuardSession();
  const sessionHydrated = useMobileSessionHydrated();
  const session = useMobileSessionSnapshot();
  const sessionScope = resolveMobileSessionAccountScope(session);
  const accountTreeKey = sessionScope ?? (isAuthed ? "auth-pending" : "guest");
  const { consent } = useConsentStore();
  const queryClient = useMemo(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: customerQueryDefaults,
        },
      }),
    [],
  );
  const posthogConfig = useMemo(() => getObservabilityConfig(), []);
  // Fenced construction: analytics init failure degrades to the no-op client
  // instead of crashing boot (see createPostHogClient for the incident note).
  // PDPA: gate construction on explicit analytics consent.
  const posthogClient = useMemo(
    () =>
      createPostHogClient(posthogConfig, {
        analyticsConsentGranted: consent.product_analytics,
      }),
    [posthogConfig, consent.product_analytics],
  );
  const fontsReady = areLaunchFontsReady({
    platform: Platform.OS,
    loaded: fontsLoaded,
    error: fontError,
  });
  // Launch 1 on a fresh install opens on the market's shell: the routed tree
  // (and CustomerShellProvider's one read per launch) waits for the shell
  // answer, at most CUSTOMER_SHELL_LAUNCH_HOLD_MS. Only a device that never
  // remembered an answer (and has no returning marker) waits; under the Launch
  // V2 overlay that wait is hidden. A returning launch never waits for the
  // network, overlay or not. See resolveShellLaunchHold.
  const shellHold = useCustomerShellLaunchHold();
  const appReady = fontsReady && sessionReady && sessionHydrated && !shellHold;
  const LaunchIntro = useLaunchIntro();

  useEffect(() => {
    initConsentStoreAsync();
    initObservability();
  }, []);

  // GA4 web destination — only when marketing_analytics is granted AND a
  // measurement id is configured. ensureGtagLoaded injects gtag.js once;
  // without window.gtag the adapter no-ops. Bus also gates "GA" via
  // DESTINATION_CONSENT_PURPOSE → marketing_analytics.
  useEffect(() => {
    const measurementId = posthogConfig?.gaMeasurementId?.trim() ?? "";
    if (!measurementId) {
      unregisterAnalyticsAdapter("GA");
      return;
    }

    if (!consent.marketing_analytics) {
      updateGtagAnalyticsConsent(measurementId, false);
      unregisterAnalyticsAdapter("GA");
      return;
    }

    if (!appReady) {
      unregisterAnalyticsAdapter("GA");
      return;
    }

    if (!ensureGtagLoaded(measurementId)) {
      unregisterAnalyticsAdapter("GA");
      return;
    }
    updateGtagAnalyticsConsent(measurementId, true);
    registerAnalyticsAdapter(createGA4Adapter(measurementId));
    configureGtagMeasurement(measurementId);
    return () => unregisterAnalyticsAdapter("GA");
  }, [appReady, consent.marketing_analytics, posthogConfig?.gaMeasurementId]);

  // Login/logout must not serve the previous identity's cached resource data.
  useEffect(
    () => createSessionQueryCacheBridge({ queryClient }),
    [queryClient],
  );

  const routedContent = appReady ? (
    <>
      <DeepLinkReplay />
      <RouteAnalyticsTracker />
      <AnalyticsIdentityBridge />
      <ConsentAccountLinkBridge session={session} />
      {/* F5 — re-syncs the native GoGoTrack monitor with the fresh JWT when the
          customer has opted in, even if they never open the GoGoTrack tab. */}
      <GoGoTrackBackgroundPromptBridge />
      <PushNotificationBridge />
      <PushSubscriptionChangeBridge />
      <SessionReplayGate />
      <AccountResourceWarmup />
      <PublicCatalogRefetchOnFocus />
      <AppLifecycleTracker />
      <ClickoutLiveActivityLifecycle />
      <FirstClickOutPushPrompt />
      <ToastProvider>
        <FavoriteBrandsProvider key={accountTreeKey}>
          {children}
        </FavoriteBrandsProvider>
      </ToastProvider>
    </>
  ) : (
    <AppLaunchScreen />
  );

  const appTree = (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <NavDensityProvider>
          <SafeAreaProvider initialMetrics={initialWindowMetrics}>
            <LocaleProvider fallback={<AppLaunchScreen />}>
              {appReady ? (
                <PrivacyScreenGuard>
                  <LegalReacceptanceGate>{routedContent}</LegalReacceptanceGate>
                </PrivacyScreenGuard>
              ) : (
                routedContent
              )}
            </LocaleProvider>
            {/* Launch V2: sibling after the routed tree, z 9990 (below the
                privacy cover). Renders nothing unless the build flag is on. */}
            <LaunchOverlay
              appReady={appReady}
              sessionReady={sessionReady}
              isAuthed={isAuthed}
              Intro={LaunchIntro}
            />
          </SafeAreaProvider>
        </NavDensityProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );

  // Platform-split root: native mounts PostHogProvider (autocapture off);
  // web skips the provider entirely (lifecycle spam on tab switch — D4/D10).
  // createPostHogClient is still called on both so the bus adapter is registered
  // when consent + key are present (web → posthog-js, native → posthog-react-native).
  return (
    <CustomerShellProvider ready={appReady}>
      <PostHogRoot
        client={posthogClient}
        configured={Boolean(posthogConfig?.posthogKey)}
      >
        {appTree}
      </PostHogRoot>
    </CustomerShellProvider>
  );
}
