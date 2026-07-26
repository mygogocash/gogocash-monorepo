import Constants from "expo-constants";
import { Platform } from "react-native";
import {
  DESTINATION_CONSENT_PURPOSE,
  EVENT_ROUTING_POLICY,
  type EventDestination,
  type EventName,
  type EventPayloadMap,
  type GlobalSuperProperties,
  type PlatformType,
} from "@gogocash/analytics-schema";

import { getMobileEnv } from "@mobile/config/env";
import {
  getActiveConsentPurposes,
  readAnalyticsConsentGrantedSync,
} from "@mobile/pdpa/cookieConsentStorage";

import {
  getRegisteredAnalyticsAdapter,
  getRegisteredAnalyticsAdapters,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
  type AnalyticsDestinationAdapter,
} from "./adapters";

export type { AnalyticsDestinationAdapter };
export { registerAnalyticsAdapter, unregisterAnalyticsAdapter };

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

export function getGlobalSuperProperties(
  loginState: "authenticated" | "guest" = "guest",
): GlobalSuperProperties {
  const envRaw = getMobileEnv().appEnv || "development";
  const env: "production" | "staging" | "development" =
    envRaw === "production"
      ? "production"
      : envRaw === "staging"
        ? "staging"
        : "development";

  const platform: PlatformType =
    Platform.OS === "web" ? "web" : Platform.OS === "ios" ? "ios" : "android";
  const appVersion = Constants.expoConfig?.version || "1.0.0";
  const appBuild =
    Constants.expoConfig?.ios?.buildNumber ||
    String(Constants.expoConfig?.android?.versionCode || "1");

  return {
    platform,
    app_version: appVersion,
    app_build: appBuild,
    env,
    locale: "en",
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
 */
function consentedDestinations(
  destinations: readonly EventDestination[],
): EventDestination[] {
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
  loginState: "authenticated" | "guest" = "guest",
): void {
  try {
    // PDPA Gate: product_analytics consent required for non-essential telemetry
    if (
      !readAnalyticsConsentGrantedSync() &&
      event !== "consent_banner_shown" &&
      event !== "consent_granted"
    ) {
      return;
    }

    const superProps = getGlobalSuperProperties(loginState);
    const fullPayload: Record<string, unknown> = {
      ...superProps,
      ...(payload as Record<string, unknown>),
    };

    const targetDestinations = consentedDestinations(
      EVENT_ROUTING_POLICY[event] || ["PH"],
    );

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
