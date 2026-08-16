import * as Application from "expo-application";
import Constants from "expo-constants";
import { Platform } from "react-native";
import {
  DESTINATION_CONSENT_PURPOSE,
  EVENT_ROUTING_POLICY,
  LEGITIMATE_INTEREST_EVENTS,
  projectEventPayload,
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
  getAnalyticsMarket,
  type AnalyticsLocale,
  type AnalyticsLoginState,
  _resetAnalyticsAmbientForTesting,
  setAnalyticsLocale,
  setAnalyticsLoginState,
} from "./analyticsAmbient";
import {
  getRegisteredAnalyticsAdapter,
  getRegisteredAnalyticsAdapters,
  registerAnalyticsAdapter as registerAdapter,
  unregisterAnalyticsAdapter,
  type AnalyticsDestinationAdapter,
} from "./adapters";
// Intentionally no posthog-js / posthog-react-native import — vendor SDKs live
// behind createPostHogClient.{web,native}.ts and the PH adapter registry.

export type { AnalyticsDestinationAdapter, AnalyticsLocale, AnalyticsLoginState };
export {
  unregisterAnalyticsAdapter,
  setAnalyticsLocale,
  setAnalyticsLoginState,
  getAnalyticsLocale,
  getAnalyticsLoginState,
  _resetAnalyticsAmbientForTesting,
};

let currentClientIdentity: {
  distinctId: string;
  traits?: Record<string, unknown>;
} | null = null;

function identifyAdapter(
  adapter: AnalyticsDestinationAdapter,
  distinctId: string,
  traits?: Record<string, unknown>,
): void {
  try {
    adapter.identify?.(distinctId, traits);
  } catch (error) {
    console.warn(
      `[analytics-bus] Adapter ${adapter.name} threw on identify`,
      error,
    );
  }
}

/**
 * Register a destination and immediately synchronize the signed-in identity.
 * Consent-gated adapters such as GA can disappear and return while the active
 * account changes, so late registration must not inherit a stale vendor ID.
 */
export function registerAnalyticsAdapter(
  adapter: AnalyticsDestinationAdapter,
): void {
  registerAdapter(adapter);
  if (currentClientIdentity) {
    identifyAdapter(
      adapter,
      currentClientIdentity.distinctId,
      currentClientIdentity.traits,
    );
  }
}

/** Test-only — prevents identity state leaking between isolated bus suites. */
export function _resetAnalyticsIdentityForTesting(): void {
  currentClientIdentity = null;
}

/** Rotate the session after this much wall-clock idle time (PH-1.1 item 4). */
const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

let activeSessionId: string | null = null;
let lastActivityAt: number | null = null;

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
  lastActivityAt = null;
  endShoppingJourney();
}

/**
 * PH-2.1: `journey_id` correlates one shopping intent — cashback activation
 * start through deeplink mint, link open/failure, and abandonment — across
 * events that may fire from different call sites (and, for `affiliate_*`,
 * even from the server). Unlike `analytics_session_id` (one per app session),
 * a journey is minted fresh every time the user starts a NEW activation, so
 * two brands browsed in the same session never share a journey_id.
 */
let currentJourneyId: string | null = null;
let pendingBrandDetailJourney: {
  brandId: string;
  journeyId: string;
} | null = null;

function mintShoppingJourney(): string {
  const rand = () => Math.random().toString(36).slice(2);
  currentJourneyId = `j_${Date.now().toString(36)}_${rand()}`;
  return currentJourneyId;
}

export function startShoppingJourney(): string {
  pendingBrandDetailJourney = null;
  return mintShoppingJourney();
}

/**
 * Start the journey at the internal brand-detail navigation boundary. The
 * pending brand binding is memory-only and contains the bounded internal offer
 * id; it is consumed once by the first matching cashback activation.
 */
export function startBrandDetailJourney(brandId: string): string {
  // Rotate an idle analytics session before creating the journey. Otherwise a
  // track immediately after this call could rotate the session and erase the
  // just-created handoff before the member reaches Shop Now.
  touchAnalyticsSession();
  const journeyId = mintShoppingJourney();
  pendingBrandDetailJourney = { brandId, journeyId };
  return journeyId;
}

/**
 * Reuse and consume one same-brand detail journey. A repeat activation, a
 * different brand, a direct deep link, or any session reset mints fresh.
 */
export function startCashbackActivationJourney(brandId: string): string {
  touchAnalyticsSession();
  const pending = pendingBrandDetailJourney;
  pendingBrandDetailJourney = null;

  if (pending?.brandId === brandId && currentJourneyId === pending.journeyId) {
    return pending.journeyId;
  }

  return mintShoppingJourney();
}

export function getCurrentJourneyId(): string | undefined {
  return currentJourneyId ?? undefined;
}

export function endShoppingJourney(): void {
  currentJourneyId = null;
  pendingBrandDetailJourney = null;
}

/**
 * Rotates `analytics_session_id` (and its `session_id` alias) when the last
 * tracked event was more than `SESSION_IDLE_TIMEOUT_MS` ago, then records
 * this call as the new last-activity timestamp. Cold start already gets a
 * fresh id lazily from `getOrCreateSessionId`; logout rotates via
 * `resetClientUser` → `resetAnalyticsSessionId`. This covers the third leg:
 * a session left idle past the timeout without an explicit logout.
 */
export function touchAnalyticsSession(now: number = Date.now()): void {
  if (
    activeSessionId &&
    lastActivityAt !== null &&
    now - lastActivityAt > SESSION_IDLE_TIMEOUT_MS
  ) {
    resetAnalyticsSessionId();
  }
  lastActivityAt = now;
}

export function resolveAnalyticsEnv(): GlobalSuperProperties["env"] {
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

  // `analytics_session_id` is the schema's canonical name; `session_id` stays
  // as an alias for dashboards already built on it. Always the same value —
  // see GlobalSuperProperties in packages/analytics-schema/src/index.ts.
  const sessionId = getOrCreateSessionId();

  const market = getAnalyticsMarket();
  return {
    platform,
    app_version: appVersion,
    app_build: appBuild,
    env: resolveAnalyticsEnv(),
    locale: getAnalyticsLocale(),
    // Launch market (M2, SEA expansion). Omitted for signed-out users and
    // pre-market accounts, so dashboards can split TH/VN/PH/LA cleanly.
    ...(market ? { market } : {}),
    login_state: loginState,
    session_id: sessionId,
    analytics_session_id: sessionId,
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
    touchAnalyticsSession();

    // PDPA Gate: product_analytics consent required unless legitimate interest.
    const consentExempt = LEGITIMATE_INTEREST_EVENTS.has(event);
    if (!readAnalyticsConsentGrantedSync() && !consentExempt) {
      return;
    }

    const superProps = getGlobalSuperProperties(loginState);
    const journeyId = getCurrentJourneyId();
    const fullPayload: Record<string, unknown> = {
      ...superProps,
      // Auto-carried, never explicit per call site — projectEventPayload
      // (PH-1.2) already strips journey_id for any event whose schema
      // doesn't declare it, so this is safe to stamp unconditionally.
      ...(journeyId ? { journey_id: journeyId } : {}),
      ...(payload as Record<string, unknown>),
    };

    // PH-1.2 runtime safety: no-ops (with a console warning) for
    // lifecycle="planned" events and for a client-side emit of a
    // source="server" event — never throws here, telemetry must not crash
    // user flows.
    const projectedPayload = projectEventPayload(event, fullPayload, {
      side: "client",
    });
    if (!projectedPayload) {
      return;
    }

    const routed = EVENT_ROUTING_POLICY[event] || ["PH"];
    const targetDestinations = consentedDestinations(routed, event);

    for (const destName of targetDestinations) {
      const adapter = getRegisteredAnalyticsAdapter(destName);
      if (adapter) {
        try {
          adapter.track(event, projectedPayload);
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
    currentClientIdentity = {
      distinctId,
      traits: traits ? { ...traits } : undefined,
    };
    for (const adapter of getRegisteredAnalyticsAdapters()) {
      identifyAdapter(adapter, distinctId, traits);
    }
  } catch (err) {
    console.warn("[analytics-bus] Identify failed", err);
  }
}

export function resetClientUser(): void {
  try {
    currentClientIdentity = null;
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
