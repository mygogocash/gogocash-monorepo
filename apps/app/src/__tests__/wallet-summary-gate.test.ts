import { describe, expect, it } from "vitest";

import { isWalletSummaryShellBlocking } from "@mobile/account/walletSummaryGate";

describe("isWalletSummaryShellBlocking", () => {
  it("isWalletSummaryShellBlocking > given backend wallet ready and list-check still loading > then holds the summary shell", () => {
    expect(
      isWalletSummaryShellBlocking({
        accountDataSource: "backend",
        walletStatus: "ready",
        txStatus: "loading",
      }),
    ).toBe(true);
  });

  it("isWalletSummaryShellBlocking > given backend wallet ready and list-check error > then holds the summary shell", () => {
    expect(
      isWalletSummaryShellBlocking({
        accountDataSource: "backend",
        walletStatus: "ready",
        txStatus: "error",
      }),
    ).toBe(true);
  });

  it("isWalletSummaryShellBlocking > given backend wallet and list-check both ready > then releases the summary shell", () => {
    expect(
      isWalletSummaryShellBlocking({
        accountDataSource: "backend",
        walletStatus: "ready",
        txStatus: "ready",
      }),
    ).toBe(false);
  });

  it("isWalletSummaryShellBlocking > given fixtures mode > then does not wait on list-check", () => {
    expect(
      isWalletSummaryShellBlocking({
        accountDataSource: "fixtures",
        walletStatus: "ready",
        txStatus: "loading",
      }),
    ).toBe(false);
  });
});
