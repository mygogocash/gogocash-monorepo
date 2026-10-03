import { AppState } from "react-native";

import { getSolanaWalletMode } from "@mobile/config/featureFlags";

import { createWalletHandBackWaiter } from "./mobileWallet.handBack";

import {
  createNativeMobileWalletClient,
  type LoadMobileWalletSdk,
  type MobileWalletSdk,
  type NativeMobileWalletClientOptions,
} from "./mobileWallet.nativeFactory";
import { createMobileWalletTokenStore } from "./mobileWallet.tokenStore";
import type {
  MobileWalletCluster,
  MobileWalletError,
} from "./mobileWallet.types";

export type { LoadMobileWalletSdk, MobileWalletSdk };

/**
 * Lazy on purpose: evaluating the MWA package calls
 * TurboModuleRegistry.getEnforcing, which throws on a binary without the
 * native module. Only this Android file may import it (contract v0 §10).
 */
async function defaultLoadMobileWalletSdk(): Promise<MobileWalletSdk> {
  const [protocol, encoding] = await Promise.all([
    import("@solana-mobile/mobile-wallet-adapter-protocol"),
    import("@solana-mobile/mobile-wallet-adapter-protocol/encoding"),
  ]);
  return {
    protocol: {
      // transact awaits the callback, so the promise it returns resolves to
      // the callback's value, not to a nested promise.
      transact: (callback, config) =>
        protocol.transact(callback, config) as unknown as ReturnType<
          typeof callback
        >,
    },
    encoding: {
      base64ToBase58: encoding.base64ToBase58,
      base58FromUint8Array: encoding.base58FromUint8Array,
      base64ToUint8Array: encoding.base64ToUint8Array,
      base64FromUint8Array: encoding.base64FromUint8Array,
    },
  };
}

function readBuildCluster(): MobileWalletCluster | null {
  const cluster = process.env.EXPO_PUBLIC_SOLANA_CLUSTER;
  return cluster === "devnet" || cluster === "mainnet" ? cluster : null;
}

/** Only the classification and raw code: no token, address or wallet. */
function reportMobileWalletError(error: MobileWalletError): void {
  void import("@mobile/observability/client")
    .then(({ captureHandledException }) => {
      captureHandledException(error, {
        surface: "solana_wallet",
        mwa_kind: error.kind,
        mwa_raw_code: error.rawCode === null ? null : String(error.rawCode),
      });
    })
    .catch(() => {
      // Telemetry is best effort; the member already has the mapped copy.
    });
}

export function createMobileWalletPlatformClient(
  overrides: Partial<NativeMobileWalletClientOptions> = {},
) {
  return createNativeMobileWalletClient({
    loadSdk: defaultLoadMobileWalletSdk,
    tokenStore: createMobileWalletTokenStore(),
    buildCluster: readBuildCluster(),
    isEnabled: () => getSolanaWalletMode() === "enabled",
    report: reportMobileWalletError,
    waitForWalletHandBack: createWalletHandBackWaiter(AppState),
    ...overrides,
  });
}

export const mobileWalletPlatformClient = createMobileWalletPlatformClient();
