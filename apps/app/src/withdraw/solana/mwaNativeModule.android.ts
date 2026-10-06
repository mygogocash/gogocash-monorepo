import { Platform, TurboModuleRegistry } from "react-native";

/**
 * Whether this binary has the MWA native module (#2997, "the MWA module is
 * present"). The MWA package reads it with `getEnforcing` on import, which
 * throws when absent; `get` answers null instead, without importing the
 * package. A binary built before the module landed (an OTA onto an older
 * build) therefore never offers the Solana option.
 */
export function isMobileWalletNativeModulePresent(): boolean {
  if (Platform.OS !== "android") return false;
  try {
    return TurboModuleRegistry.get("SolanaMobileWalletAdapter") != null;
  } catch {
    return false;
  }
}
