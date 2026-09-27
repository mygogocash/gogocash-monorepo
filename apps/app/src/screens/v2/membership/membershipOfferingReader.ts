// Metro selects membershipOfferingReader.native.ts for iOS/Android. TypeScript
// and the web bundle resolve this fallback, whose public contract is identical.
export { readMembershipStoreOffering } from "./membershipOfferingReader.web";
