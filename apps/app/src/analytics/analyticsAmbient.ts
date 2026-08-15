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

/** Test-only: restore ambient defaults between cases. */
export function _resetAnalyticsAmbientForTesting(): void {
  ambientLoginState = "guest";
  ambientLocale = "en";
}
