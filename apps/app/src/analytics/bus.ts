import { Platform } from "react-native";
import Constants from "expo-constants";
import {
  type ConsentPurpose,
  EVENT_ROUTING_POLICY,
  type EventDestination,
  type EventName,
  type EventPayloadMap,
  type GlobalSuperProperties,
  type PlatformType,
} from "@gogocash/analytics-schema";

import { getActiveConsentPurposes, readAnalyticsConsentGrantedSync } from "@mobile/pdpa/cookieConsentStorage";
import { getMobileEnv } from "@mobile/config/env";

export interface AnalyticsDestinationAdapter {
  name: EventDestination;
  track: (event: string, properties: Record<string, unknown>) => void;
  identify?: (distinctId: string, traits?: Record<string, unknown>) => void;
  reset?: () => void;
}

const registeredAdapters: Map<EventDestination, AnalyticsDestinationAdapter> = new Map();

export function registerAnalyticsAdapter(adapter: AnalyticsDestinationAdapter): void {
  registeredAdapters.set(adapter.name, adapter);
}

export function unregisterAnalyticsAdapter(name: EventDestination): void {
  registeredAdapters.delete(name);
}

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

export function getGlobalSuperProperties(loginState: "authenticated" | "guest" = "guest"): GlobalSuperProperties {
  const envRaw = getMobileEnv().appEnv || "development";
  const env: "production" | "staging" | "development" =
    envRaw === "production" ? "production" : envRaw === "staging" ? "staging" : "development";

  const platform: PlatformType = Platform.OS === "web" ? "web" : Platform.OS === "ios" ? "ios" : "android";
  const appVersion = Constants.expoConfig?.version || "1.0.0";
  const appBuild = Constants.expoConfig?.ios?.buildNumber || String(Constants.expoConfig?.android?.versionCode || "1");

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
 * Unified Event Bus entry point for client events.
 * Decoupled from vendor SDKs; validates consent & routes based on EVENT_ROUTING_POLICY.
 */
export function trackClientEvent<TName extends EventName>(
  event: TName,
  payload: EventPayloadMap[TName],
  loginState: "authenticated" | "guest" = "guest",
): void {
  try {
    // PDPA Gate: product_analytics consent required for non-essential telemetry
    if (!readAnalyticsConsentGrantedSync() && event !== "consent_banner_shown" && event !== "consent_granted") {
      return;
    }

    const superProps = getGlobalSuperProperties(loginState);
    const fullPayload: Record<string, unknown> = {
      ...superProps,
      ...(payload as Record<string, unknown>),
    };

    const targetDestinations = EVENT_ROUTING_POLICY[event] || ["PH"];

    for (const destName of targetDestinations) {
      const adapter = registeredAdapters.get(destName);
      if (adapter) {
        try {
          adapter.track(event, fullPayload);
        } catch (e) {
          console.warn(`[analytics-bus] Adapter ${destName} threw on event ${event}`, e);
        }
      }
    }
  } catch (err) {
    // Fail-safe: telemetry must never crash user flows
    console.warn(`[analytics-bus] Failed to process event ${event}`, err);
  }
}

export function identifyClientUser(distinctId: string, traits?: Record<string, unknown>): void {
  try {
    for (const adapter of registeredAdapters.values()) {
      try {
        adapter.identify?.(distinctId, traits);
      } catch (e) {
        console.warn(`[analytics-bus] Adapter ${adapter.name} threw on identify`, e);
      }
    }
  } catch (err) {
    console.warn("[analytics-bus] Identify failed", err);
  }
}

export function resetClientUser(): void {
  try {
    resetAnalyticsSessionId();
    for (const adapter of registeredAdapters.values()) {
      try {
        adapter.reset?.();
      } catch (e) {
        console.warn(`[analytics-bus] Adapter ${adapter.name} threw on reset`, e);
      }
    }
  } catch (err) {
    console.warn("[analytics-bus] Reset failed", err);
  }
}
