// Metro selects revenuecatCustomerCenter.native.ts for iOS/Android. TypeScript
// and the web bundle resolve this fallback, whose public contract is identical.
export {
  createRevenueCatCustomerCenterClient,
  revenueCatCustomerCenterClient,
} from "./revenuecatCustomerCenter.web";
