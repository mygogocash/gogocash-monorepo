import { loadAsync, useFonts } from "expo-font";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PropsWithChildren, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { createSessionQueryCacheBridge } from "@mobile/account/sessionQueryCacheBridge";
import {
  loadAdSenseAfterLaunch,
  reloadIfAdConsentWithdrawn,
  shouldLoadAdSense,
} from "@mobile/ads/adsenseLoader";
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
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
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
import { useAccountTreeKeyForSession } from "@mobile/providers/accountTreeKey";
import { AppLifecycleTracker } from "@mobile/analytics/AppLifecycleTracker";
import { ClickoutLiveActivityLifecycle } from "@mobile/liveactivity/ClickoutLiveActivityLifecycle";
import { PublicCatalogRefetchOnFocus } from "@mobile/providers/PublicCatalogRefetchOnFocus";
import { NativeConsentAlertPrompt } from "@mobile/providers/NativeConsentAlertPrompt";
import { TrackingPromptOnLaunch } from "@mobile/providers/TrackingPromptOnLaunch";
import { customerQueryDefaults } from "@mobile/query/queryDefaults";
import { PrivacyScreenGuard } from "@mobile/security/PrivacyScreenGuard";
import { loadDesignMixLightFont } from "@mobile/design/designMixFonts";
import { isDesignMixTextRulesOn } from "@mobile/design/designMixType";
import { designMixOnlyFonts, gogoCashRuntimeFonts } from "@mobile/theme/appFonts";
import { areLaunchFontsReady } from "@mobile/theme/fontLaunchGate";
import { NavDensityProvider } from "@mobile/navigation/NavDensityProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { useOtaUpdateOnLaunch } from "@mobile/updates/useOtaUpdateOnLaunch";
import { LaunchReveal } from "@mobile/launch/LaunchReveal";
import { shouldShowLaunchReveal } from "@mobile/launch/launchRevealModel";
import { preventNativeSplashAutoHide } from "@mobile/launch/nativeSplash";
import { isDesignMixOn } from "@mobile/design/designMix";
import { LegalReacceptanceGate } from "@mobile/legal/LegalReacceptanceGate";
import { MaintenanceNotice } from "@mobile/maintenance/MaintenanceNotice";
import { ConsentAccountLinkBridge } from "@mobile/pdpa/ConsentAccountLinkBridge";
import { PushNotificationBridge } from "@mobile/push/PushNotificationBridge";
import { PushSubscriptionChangeBridge } from "@mobile/push/PushSubscriptionChangeBridge";

// Subscribe at module scope — the earliest JS moment — so a deep link that
// arrives while the bootstrap gate below still withholds the router Stack is
// buffered instead of dropped (DeepLinkReplay replays it once the Stack mounts).
subscribeEarlyDeepLinkCapture();

// Launch screen option D (design mix "guideSplash"). Decided once, at module
// scope: the native splash has to be held before the first render, or it hides
// itself before the overlay that continues it has drawn.
const launchRevealEnabled = shouldShowLaunchReveal({
  alreadyShown: false,
  designMixOn: isDesignMixOn("guideSplash"),
  platform: Platform.OS,
});
if (launchRevealEnabled) preventNativeSplashAutoHide();
let launchRevealDone = false;

export function AppProviders({ children }: PropsWithChildren) {
  useOtaUpdateOnLaunch();
  const [launchRevealOn] = useState(() => launchRevealEnabled && !launchRevealDone);
  const [fontsLoaded, fontError] = useFonts(gogoCashRuntimeFonts);
  useEffect(() => {
    // Design mix only (off in every release lane): DM Sans Light for its grey helper lines.
    if (!isDesignMixTextRulesOn()) return;
    void loadDesignMixLightFont({
      doc: Platform.OS === "web" ? document : undefined,
      load: () => loadAsync(designMixOnlyFonts),
      warn: console.warn,
    });
  }, []);
  const { ready: sessionReady } = useAuthGuardSession();
  const sessionHydrated = useMobileSessionHydrated();
  const session = useMobileSessionSnapshot();
  const accountTreeKey = useAccountTreeKeyForSession(session);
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
  const appReady = fontsReady && sessionReady && sessionHydrated;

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

  // AdSense Auto ads, after the app is interactive rather than ahead of the
  // bundle (#3929). Web only: there is no AdSense SDK on native. Only after
  // marketing consent, the same gate as GA4 (#5106); withdrawing it cancels a
  // start still pending (a script already on the page: the effect below).
  useEffect(() => {
    if (
      !shouldLoadAdSense({
        platformOS: Platform.OS,
        appReady,
        marketingConsent: consent.marketing_analytics,
      })
    )
      return;
    return loadAdSenseAfterLaunch(window);
  }, [appReady, consent.marketing_analytics]);

  // #5862 P-L8: withdrawing marketing consent once AdSense is on the page
  // reloads the web page once, so the running script stops. No reload on
  // native, when the script never loaded, or twice for one withdrawal.
  const previousMarketingConsent = useRef(consent.marketing_analytics);
  useEffect(() => {
    const previous = previousMarketingConsent.current;
    previousMarketingConsent.current = consent.marketing_analytics;
    reloadIfAdConsentWithdrawn(
      {
        platformOS: Platform.OS,
        previous,
        current: consent.marketing_analytics,
      },
      Platform.OS === "web" && typeof window !== "undefined" ? window : undefined,
    );
  }, [consent.marketing_analytics]);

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
      <TrackingPromptOnLaunch />
      <NativeConsentAlertPrompt />
      {/* #6406 — a dismissible banner while the server pauses writes. Shown only
          when the API sends the maintenance code; reads keep working. */}
      <MaintenanceNotice />
      <ToastProvider>
        <FavoriteBrandsProvider key={accountTreeKey}>
          {children}
        </FavoriteBrandsProvider>
      </ToastProvider>
    </>
  ) : (
    <CustomerRouteState
      body="Preparing your GoGoCash experience."
      title="Loading GoGoCash"
      variant="loading"
    />
  );

  const appTree = (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <NavDensityProvider>
          <LocaleProvider>
            {appReady ? (
              <SafeAreaProvider>
                <PrivacyScreenGuard>
                  <LegalReacceptanceGate>{routedContent}</LegalReacceptanceGate>
                </PrivacyScreenGuard>
              </SafeAreaProvider>
            ) : (
              routedContent
            )}
          </LocaleProvider>
        </NavDensityProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );

  // Platform-split root: native mounts PostHogProvider (autocapture off);
  // web skips the provider entirely (lifecycle spam on tab switch — D4/D10).
  // createPostHogClient is still called on both so the bus adapter is registered
  // when consent + key are present (web → posthog-js, native → posthog-react-native).
  return (
    <PostHogRoot
      client={posthogClient}
      configured={Boolean(posthogConfig?.posthogKey)}
    >
      {appTree}
      <LaunchReveal
        enabled={launchRevealOn}
        onDone={() => {
          launchRevealDone = true;
        }}
        ready={appReady}
      />
    </PostHogRoot>
  );
}
