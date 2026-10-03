import {
  MobileWalletError,
  type MobileWalletPlatformClient,
} from "./mobileWallet.types";

/**
 * iOS and web: MWA is Android-only (contract v0 §10). This stub reports
 * "unavailable" and never references the MWA package, so neither bundle can
 * resolve it.
 */
export function createUnsupportedMobileWalletClient(): MobileWalletPlatformClient {
  const reject = async (): Promise<never> => {
    throw new MobileWalletError("unavailable", "unavailable", false);
  };
  return {
    supportsMobileWallet: false,
    isAvailable: () => false,
    connect: reject,
    signConsent: reject,
    requiresSingleSession: () => false,
    signConsentSingleSession: reject,
  };
}
