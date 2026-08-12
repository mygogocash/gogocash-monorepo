import type { GoGoPassPaywallProps } from "./GoGoPassPaywall.types";

// The RevenueCat paywall has no web implementation. Rendering nothing keeps
// the existing custom checkout as the web purchase surface.
export const isGoGoPassPaywallSupported = false;

export function GoGoPassPaywall(_props: GoGoPassPaywallProps) {
  return null;
}
