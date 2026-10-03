import { describe, expect, it } from "vitest";

import { createMobileWalletPlatformClient } from "./mobileWallet.web";
import { MobileWalletError } from "./mobileWallet.types";

const CTX = {
  userId: "64b000000000000000000001",
  cluster: "devnet",
  siwsUri: "https://app-staging.gogocash.co",
};
const CONNECTION = {
  address: "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4",
  addressBase64: "AAAA",
  walletLabel: null,
  authToken: "token",
  authorizedChain: "solana:devnet",
  walletUriBase: null,
} as const;

describe("web MWA client", () => {
  it("reports the wallet as unsupported and unavailable", () => {
    const client = createMobileWalletPlatformClient();
    expect(client.supportsMobileWallet).toBe(false);
    expect(client.isAvailable()).toBe(false);
    expect(client.requiresSingleSession(CONNECTION)).toBe(false);
  });

  it("rejects connect, signConsent and the fallback with unavailable", async () => {
    const client = createMobileWalletPlatformClient();
    for (const attempt of [
      client.connect(CTX),
      client.signConsent(CTX, { connection: CONNECTION, message: "AA==" }),
      client.signConsentSingleSession(CTX, {
        connection: CONNECTION,
        requestChallenge: async () => ({ message: "AA==" }),
      }),
    ]) {
      await expect(attempt).rejects.toBeInstanceOf(MobileWalletError);
      await expect(attempt).rejects.toMatchObject({
        kind: "unavailable",
        copyKey: "unavailable",
        report: false,
      });
    }
  });
});
