/**
 * Module-level ambient context for analytics super properties.
 *
 * Kept free of Expo / React Native imports so LocaleProvider (and the render
 * harness that mounts it) can write locale without pulling expo-constants.
 */

export type AnalyticsLoginState = "authenticated" | "guest";
export type AnalyticsLocale = "en" | "th" | "vi";

let ambientLoginState: AnalyticsLoginState = "guest";
let ambientLocale: AnalyticsLocale = "en";
// Launch market from the server-authoritative session (M2, SEA expansion).
// Undefined until a session with a market is observed — pre-market accounts
// and signed-out users simply carry no market dimension.
let ambientMarket: string | undefined;

/** Written by RouteAnalyticsTracker. */
export function setAnalyticsLoginState(state: AnalyticsLoginState): void {
  ambientLoginState = state;
}

/** Written by LocaleProvider. */
export function setAnalyticsLocale(locale: AnalyticsLocale): void {
  ambientLocale = locale;
}

export function getAnalyticsLoginState(): AnalyticsLoginState {
  return ambientLoginState;
}

export function getAnalyticsLocale(): AnalyticsLocale {
  return ambientLocale;
}

/** Written by RouteAnalyticsTracker from the session snapshot. */
export function setAnalyticsMarket(market: string | undefined): void {
  ambientMarket =
    typeof market === "string" && market.trim() ? market.trim() : undefined;
}

export function getAnalyticsMarket(): string | undefined {
  return ambientMarket;
}

/** Test-only: restore ambient defaults between cases. */
export function _resetAnalyticsAmbientForTesting(): void {
  ambientLoginState = "guest";
  ambientLocale = "en";
  ambientMarket = undefined;
}
