import { createUnsupportedMobileWalletClient } from "./mobileWallet.unsupported";

// MWA here is the React Native Android transport; the web build never offers a
// Solana wallet and its bundle must not contain the package (contract v0 §10).
export function createMobileWalletPlatformClient() {
  return createUnsupportedMobileWalletClient();
}

export const mobileWalletPlatformClient = createMobileWalletPlatformClient();
