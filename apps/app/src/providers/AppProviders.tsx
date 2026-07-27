import { useFonts } from "expo-font";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PostHogProvider } from "posthog-react-native";
import { PropsWithChildren, useEffect, useMemo } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { createSessionQueryCacheBridge } from "@mobile/account/sessionQueryCacheBridge";
import { AnalyticsIdentityBridge } from "@mobile/analytics/AnalyticsIdentityBridge";
import {
  createPostHogClient,
  noOpPostHogClient,
} from "@mobile/analytics/createPostHogClient";
import { RouteAnalyticsTracker } from "@mobile/analytics/RouteAnalyticsTracker";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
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
import {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import { createGA4Adapter } from "@mobile/analytics/destinations/ga4";
import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { GoGoTrackBackgroundPromptBridge } from "@mobile/gototrack/GoGoTrackBackgroundPromptBridge";
import { DeepLinkReplay } from "@mobile/navigation/DeepLinkReplay";
import { subscribeEarlyDeepLinkCapture } from "@mobile/navigation/pendingDeepLink";
import { AccountResourceWarmup } from "@mobile/providers/AccountResourceWarmup";
import { PublicCatalogRefetchOnFocus } from "@mobile/providers/PublicCatalogRefetchOnFocus";
import { customerQueryDefaults } from "@mobile/query/queryDefaults";
import { PrivacyScreenGuard } from "@mobile/security/PrivacyScreenGuard";
import { gogoCashRuntimeFonts } from "@mobile/theme/appFonts";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { useOtaUpdateOnLaunch } from "@mobile/updates/useOtaUpdateOnLaunch";

// Subscribe at module scope — the earliest JS moment — so a deep link that
// arrives while the bootstrap gate below still withholds the router Stack is
// buffered instead of dropped (DeepLinkReplay replays it once the Stack mounts).
subscribeEarlyDeepLinkCapture();

export function AppProviders({ children }: PropsWithChildren) {
  useOtaUpdateOnLaunch();
  const [fontsLoaded, fontError] = useFonts(gogoCashRuntimeFonts);
  const { ready: sessionReady } = useAuthGuardSession();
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
  const fontsReady = fontsLoaded || Boolean(fontError);
  const appReady = fontsReady && sessionReady;

  useEffect(() => {
    initConsentStoreAsync();
    initObservability();
  }, []);

  // GA4 web destination. The adapter no-ops unless window.gtag exists (nothing loads
  // gtag today), and the bus additionally gates "GA" behind marketing_analytics via
  // DESTINATION_CONSENT_PURPOSE — so registering it here cannot send anything the
  // visitor has not allowed. Wired now so the 35 "GA"-routed events in the dictionary
  // stop being silently dropped by a missing adapter.
  // TODO(#894-followup): `createGA4Adapter` needs the measurement id for its
  // identify/reset gtag("config") calls; add it to getObservabilityConfig when the
  // gtag snippet is actually loaded on web.
  useEffect(() => {
    if (!consent.marketing_analytics) {
      unregisterAnalyticsAdapter("GA");
      return;
    }
    registerAnalyticsAdapter(createGA4Adapter());
    return () => unregisterAnalyticsAdapter("GA");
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
      {/* F5 — re-syncs the native GoGoTrack monitor with the fresh JWT when the
          customer has opted in, even if they never open the GoGoTrack tab. */}
      <GoGoTrackBackgroundPromptBridge />
      <AccountResourceWarmup />
      <PublicCatalogRefetchOnFocus />
      <ToastProvider>
        <FavoriteBrandsProvider>{children}</FavoriteBrandsProvider>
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
        <LocaleProvider>
          {appReady ? (
            <SafeAreaProvider>
              <PrivacyScreenGuard>{routedContent}</PrivacyScreenGuard>
            </SafeAreaProvider>
          ) : (
            routedContent
          )}
        </LocaleProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );

  // Keyless (local/web dev): still mount the provider with a no-op client and
  // autocapture disabled so usePostHog() resolves a client (no warning overlay)
  // without creating a real PostHog instance or sending any network traffic.
  if (!posthogConfig?.posthogKey) {
    return (
      <PostHogProvider autocapture={false} client={noOpPostHogClient}>
        {appTree}
      </PostHogProvider>
    );
  }

  return <PostHogProvider client={posthogClient}>{appTree}</PostHogProvider>;
}
