import type { ConsentPurpose, EventName } from "@gogocash/analytics-schema";

/**
 * Narrow sink so cookieConsentStorage can emit consent_granted / consent_revoked
 * without importing the analytics bus (bus → cookieConsentStorage would cycle).
 * AppProviders / bus bootstrap wires this to trackClientEvent.
 */
export type ConsentAnalyticsSink = (
  event: Extract<EventName, "consent_granted" | "consent_revoked">,
  properties: Record<string, unknown>,
) => void;

let sink: ConsentAnalyticsSink | null = null;

export function setConsentAnalyticsSink(
  next: ConsentAnalyticsSink | null,
): void {
  sink = next;
}

export function _resetConsentAnalyticsSinkForTesting(): void {
  sink = null;
}

export function emitConsentGranted(properties: {
  purposes: ConsentPurpose[];
  method: string;
  consent_id: string;
  cross_border_ack: boolean;
}): void {
  try {
    sink?.("consent_granted", properties);
  } catch (error) {
    console.warn("[consentAnalytics] consent_granted sink failed", error);
  }
}

export function emitConsentRevoked(properties: {
  purposes_revoked: ConsentPurpose[];
}): void {
  try {
    sink?.("consent_revoked", properties);
  } catch (error) {
    console.warn("[consentAnalytics] consent_revoked sink failed", error);
  }
}
