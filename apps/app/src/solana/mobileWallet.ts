// Metro selects mobileWallet.android.ts / .ios.ts / .web.ts. TypeScript
// resolves this fallback, whose public contract is identical.
export {
  createMobileWalletPlatformClient,
  mobileWalletPlatformClient,
} from "./mobileWallet.web";
