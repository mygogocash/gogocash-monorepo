// Metro selects GoGoPassPaywall.native.tsx for iOS/Android. TypeScript and the
// web bundle resolve this fallback, whose public contract is identical.
export {
  GoGoPassPaywall,
  isGoGoPassPaywallSupported,
} from "./GoGoPassPaywall.web";
