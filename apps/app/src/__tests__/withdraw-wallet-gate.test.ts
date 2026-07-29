import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  resolveWithdrawAvailableBalance,
  resolveWithdrawAvailableBalanceUsd,
  shouldBlockWithdrawForm,
} from "@mobile/withdraw/withdrawWalletGate";

const moneyActionSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerMoneyActionScreen.tsx",
  ),
  "utf8",
);

describe("resolveWithdrawAvailableBalance", () => {
  it("resolveWithdrawAvailableBalance > given backend wallet not ready > then returns null (never a fake 0)", () => {
    expect(resolveWithdrawAvailableBalance("backend", null)).toBeNull();
    expect(resolveWithdrawAvailableBalance("backend", undefined)).toBeNull();
    expect(resolveWithdrawAvailableBalance("backend", { message: "oops" })).toBeNull();
  });

  it("resolveWithdrawAvailableBalance > given backend check payload > then returns netAmountTHB including genuine zero", () => {
    expect(
      resolveWithdrawAvailableBalance("backend", {
        netAmount: 0,
        netAmountTHB: 0,
        totalPayoutTHB: 0,
        totalPayoutUSD: 0,
      }),
    ).toBe(0);
    expect(
      resolveWithdrawAvailableBalance("backend", {
        netAmount: 1250.5,
        netAmountTHB: 1250.5,
        totalPayoutTHB: 0,
        totalPayoutUSD: 0,
      }),
    ).toBe(1250.5);
  });

  it("resolveWithdrawAvailableBalance > given fixtures mode > then returns fixture seed minus local deduction", () => {
    expect(resolveWithdrawAvailableBalance("fixtures", null, 0, 3180.24)).toBe(3180.24);
    expect(resolveWithdrawAvailableBalance("fixtures", null, 500, 3180.24)).toBe(2680.24);
  });
});

describe("resolveWithdrawAvailableBalanceUsd", () => {
  it("resolveWithdrawAvailableBalanceUsd > given backend wallet not ready > then returns null", () => {
    expect(resolveWithdrawAvailableBalanceUsd("backend", null)).toBeNull();
  });

  it("resolveWithdrawAvailableBalanceUsd > given backend check payload > then returns netAmount", () => {
    expect(
      resolveWithdrawAvailableBalanceUsd("backend", {
        netAmount: 12.5,
        netAmountTHB: 400,
        totalPayoutTHB: 0,
        totalPayoutUSD: 0,
      }),
    ).toBe(12.5);
  });
});

describe("shouldBlockWithdrawForm", () => {
  it("shouldBlockWithdrawForm > given backend loading/error/offline > then blocks the form", () => {
    expect(shouldBlockWithdrawForm("backend", "loading")).toBe(true);
    expect(shouldBlockWithdrawForm("backend", "error")).toBe(true);
    expect(shouldBlockWithdrawForm("backend", "offline")).toBe(true);
    expect(shouldBlockWithdrawForm("backend", "disabled")).toBe(true);
  });

  it("shouldBlockWithdrawForm > given backend ready or empty > then does not block", () => {
    expect(shouldBlockWithdrawForm("backend", "ready")).toBe(false);
    expect(shouldBlockWithdrawForm("backend", "empty")).toBe(false);
  });

  it("shouldBlockWithdrawForm > given fixtures mode > then never blocks on wallet status", () => {
    expect(shouldBlockWithdrawForm("fixtures", "loading")).toBe(false);
    expect(shouldBlockWithdrawForm("fixtures", "error")).toBe(false);
  });
});

describe("CustomerMoneyActionScreen withdraw wallet gate (source)", () => {
  it("CustomerMoneyActionScreen > withdraw mode > gates on shouldBlockWithdrawForm + CustomerAccountResourceState", () => {
    expect(moneyActionSource).toContain(
      'from "@mobile/withdraw/withdrawWalletGate"',
    );
    expect(moneyActionSource).toContain("shouldBlockWithdrawForm(");
    expect(moneyActionSource).toContain("CustomerAccountResourceState");
    expect(moneyActionSource).toContain('resourceLabel="wallet"');
  });
});
