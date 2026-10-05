import { createUnsupportedMobileWalletClient } from "./mobileWallet.unsupported";

// MWA is Android-only; iOS never offers a Solana wallet (contract v0 §10). The
// package is also excluded from iOS autolinking in package.json.
export function createMobileWalletPlatformClient() {
  return createUnsupportedMobileWalletClient();
}

export const mobileWalletPlatformClient = createMobileWalletPlatformClient();
