import { Platform } from "react-native";

/**
 * Is this page running inside MiniPay's (Opera) injected wallet browser?
 *
 * Split out of `minipaySiwe.ts` (#5364), which re-exports all three names, so
 * its importers are unchanged. `api/clientBuildHeader.ts` asks this question,
 * and the sign-in transports (`firebaseLogin.ts` among them) now import that
 * module to send the build header. Reading it through `minipaySiwe.ts`, which
 * imports `firebaseLogin.ts`, made a require cycle Metro reports on every boot:
 * firebaseLogin -> clientBuildHeader -> minipaySiwe -> firebaseLogin.
 *
 * Keep this file free of sign-in imports, or the cycle comes back.
 */

type EthereumRequestArgs = {
  method: string;
  params?: unknown[];
};

export type MiniPayEthereumProvider = {
  isMiniPay?: boolean;
  request: (args: EthereumRequestArgs) => Promise<unknown>;
};

/** True when this page is running inside MiniPay's injected wallet browser. */
export function isMiniPayRuntime(): boolean {
  return Boolean(readMiniPayEthereumProvider()?.isMiniPay);
}

export function readMiniPayEthereumProvider(): MiniPayEthereumProvider | null {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return null;
  }
  const ethereum = (window as unknown as { ethereum?: MiniPayEthereumProvider })
    .ethereum;
  if (!ethereum || typeof ethereum.request !== "function") {
    return null;
  }
  if (ethereum.isMiniPay !== true) {
    return null;
  }
  return ethereum;
}
