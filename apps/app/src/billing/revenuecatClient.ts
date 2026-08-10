// Metro selects revenuecatClient.native.ts for iOS/Android. TypeScript and the
// web bundle resolve this fallback, whose public contract is identical.
export {
  createRevenueCatPlatformClient,
  revenueCatPlatformClient,
} from "./revenuecatClient.web";
