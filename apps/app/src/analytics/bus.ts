import * as Application from "expo-application";
import Constants from "expo-constants";
import { Platform } from "react-native";
import {
  DESTINATION_CONSENT_PURPOSE,
  EVENT_ROUTING_POLICY,
  LEGITIMATE_INTEREST_EVENTS,
  type EventDestination,
  type EventName,
  type EventPayloadMap,
  type GlobalSuperProperties,
  type PlatformType,
} from "@gogocash/analytics-schema";

import { getMobileEnv, isProductionMobileEnv } from "@mobile/config/env";
import {
  getActiveConsentPurposes,
  readAnalyticsConsentGrantedSync,
} from "@mobile/pdpa/cookieConsentStorage";
import { setConsentAnalyticsSink } from "@mobile/pdpa/consentAnalytics";

import {
  getAnalyticsLocale,
  getAnalyticsLoginState,
  type AnalyticsLocale,
  type AnalyticsLoginState,
  _resetAnalyticsAmbientForTesting,
  setAnalyticsLocale,
  setAnalyticsLoginState,
} from "./analyticsAmbient";
import {
  getRegisteredAnalyticsAdapter,
  getRegisteredAnalyticsAdapters,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
  type AnalyticsDestinationAdapter,
} from "./adapters";
// Intentionally no posthog-js / posthog-react-native import — vendor SDKs live
// behind createPostHogClient.{web,native}.ts and the PH adapter registry.

export type { AnalyticsDestinationAdapter, AnalyticsLocale, AnalyticsLoginState };
export {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
  setAnalyticsLocale,
  setAnalyticsLoginState,
  getAnalyticsLocale,
  getAnalyticsLoginState,
  _resetAnalyticsAmbientForTesting,
};

let activeSessionId: string | null = null;

export function getOrCreateSessionId(): string {
  if (!activeSessionId) {
    const rand = () => Math.random().toString(36).slice(2);
    activeSessionId = `s_${Date.now().toString(36)}_${rand()}`;
  }
  return activeSessionId;
}

export function resetAnalyticsSessionId(): void {
  const rand = () => Math.random().toString(36).slice(2);
  activeSessionId = `s_${Date.now().toString(36)}_${rand()}`;
}

function resolveAnalyticsEnv(): GlobalSuperProperties["env"] {
  const mobileEnv = getMobileEnv();
  // Beta production hosts often ship with EXPO_PUBLIC_APP_ENV=staging — host
  // evidence must win so live beta is not reported as staging (D1).
  if (isProductionMobileEnv(mobileEnv)) {
    return "production";
  }
  if (mobileEnv.appEnv === "staging") {
    return "staging";
  }
  return "development";
}

export function getGlobalSuperProperties(
  loginState: AnalyticsLoginState = getAnalyticsLoginState(),
): GlobalSuperProperties {
  const platform: PlatformType =
    Platform.OS === "web" ? "web" : Platform.OS === "ios" ? "ios" : "android";
  // expo-application feeds native $app_version / $app_build; web falls back to
  // the Expo config (Application.native* is null in the browser).
  const appVersion =
    Application.nativeApplicationVersion ||
    Constants.expoConfig?.version ||
    "1.0.0";
  const appBuild =
    Application.nativeBuildVersion ||
    Constants.expoConfig?.ios?.buildNumber ||
    String(Constants.expoConfig?.android?.versionCode || "1");

  return {
    platform,
    app_version: appVersion,
    app_build: appBuild,
    env: resolveAnalyticsEnv(),
    locale: getAnalyticsLocale(),
    login_state: loginState,
    session_id: getOrCreateSessionId(),
    consent_purposes: getActiveConsentPurposes(),
    schema_version: 1,
  };
}

/**
 * Narrow a routing policy's destinations to the ones the visitor's granted purposes
 * actually permit. The banner offers per-purpose toggles, so routing alone is not
 * authority to send: denying `marketing_analytics` has to stop marketing destinations
 * even while `product_analytics` is granted.
 *
 * Legitimate-interest events skip the purpose intersection so consent audit events
 * still reach PostHog when product_analytics is denied (D15).
 */
function consentedDestinations(
  destinations: readonly EventDestination[],
  event: EventName,
): EventDestination[] {
  if (LEGITIMATE_INTEREST_EVENTS.has(event)) {
    return [...destinations];
  }
  const granted = new Set(getActiveConsentPurposes());
  return destinations.filter((name) =>
    granted.has(DESTINATION_CONSENT_PURPOSE[name]),
  );
}

/**
 * Unified Event Bus entry point for client events.
 * Decoupled from vendor SDKs; validates consent & routes based on EVENT_ROUTING_POLICY
 * intersected with the visitor's granted PDPA purposes.
 */
export function trackClientEvent<TName extends EventName>(
  event: TName,
  payload: EventPayloadMap[TName],
  loginState: AnalyticsLoginState = getAnalyticsLoginState(),
): void {
  try {
    // PDPA Gate: product_analytics consent required unless legitimate interest.
    const consentExempt = LEGITIMATE_INTEREST_EVENTS.has(event);
    if (!readAnalyticsConsentGrantedSync() && !consentExempt) {
      return;
    }

    const superProps = getGlobalSuperProperties(loginState);
    const fullPayload: Record<string, unknown> = {
      ...superProps,
      ...(payload as Record<string, unknown>),
    };

    const routed = EVENT_ROUTING_POLICY[event] || ["PH"];
    const targetDestinations = consentedDestinations(routed, event);

    for (const destName of targetDestinations) {
      const adapter = getRegisteredAnalyticsAdapter(destName);
      if (adapter) {
        try {
          adapter.track(event, fullPayload);
        } catch (e) {
          console.warn(
            `[analytics-bus] Adapter ${destName} threw on event ${event}`,
            e,
          );
        }
      }
    }
  } catch (err) {
    // Fail-safe: telemetry must never crash user flows
    console.warn(`[analytics-bus] Failed to process event ${event}`, err);
  }
}

export function identifyClientUser(
  distinctId: string,
  traits?: Record<string, unknown>,
): void {
  try {
    for (const adapter of getRegisteredAnalyticsAdapters()) {
      try {
        adapter.identify?.(distinctId, traits);
      } catch (e) {
        console.warn(
          `[analytics-bus] Adapter ${adapter.name} threw on identify`,
          e,
        );
      }
    }
  } catch (err) {
    console.warn("[analytics-bus] Identify failed", err);
  }
}

export function resetClientUser(): void {
  try {
    resetAnalyticsSessionId();
    for (const adapter of getRegisteredAnalyticsAdapters()) {
      try {
        adapter.reset?.();
      } catch (e) {
        console.warn(
          `[analytics-bus] Adapter ${adapter.name} threw on reset`,
          e,
        );
      }
    }
  } catch (err) {
    console.warn("[analytics-bus] Reset failed", err);
  }
}

/** Wire consent audit emits without an import cycle (storage → sink → bus). */
export function wireConsentAnalyticsSink(): void {
  setConsentAnalyticsSink((event, properties) => {
    if (event === "consent_granted") {
      trackClientEvent(
        "consent_granted",
        properties as unknown as EventPayloadMap["consent_granted"],
      );
      return;
    }
    trackClientEvent(
      "consent_revoked",
      properties as unknown as EventPayloadMap["consent_revoked"],
    );
  });
}

wireConsentAnalyticsSink();
