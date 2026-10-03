/**
 * iOS, web and every non-Android build: there is never a Mobile Wallet
 * Adapter native module (contract v0 §10). Metro picks
 * `mwaNativeModule.android.ts` on Android; this file never names the module,
 * so the web bundle cannot contain it.
 */
export function isMobileWalletNativeModulePresent(): boolean {
  return false;
}
