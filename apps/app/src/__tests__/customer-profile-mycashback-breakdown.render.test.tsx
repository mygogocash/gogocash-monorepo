import { createElement, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerMyCashbackSetupScreen } from "@mobile/screens/CustomerMyCashbackSetupScreen";

const accountDataSource = vi.hoisted(() => ({ current: "backend" as string }));
const wallet = vi.hoisted(() => ({
  netAmountTHB: 85.53 as number | null,
  linkedMyCashbackTHB: null as number | null,
}));
const linkedAccounts = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; masked: string }>,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: accountDataSource.current }),
}));

vi.mock("@mobile/account/useProfileWalletAmount", () => ({
  useProfileWalletAmount: () => ({
    amount:
      wallet.netAmountTHB === null ? "—" : String(wallet.netAmountTHB),
    isLoading: false,
    netAmountTHB: wallet.netAmountTHB,
  }),
  useLinkedMyCashbackAvailableTHB: () => wallet.linkedMyCashbackTHB,
}));

vi.mock("@mobile/account/useLinkedMyCashbackAccountRows", () => ({
  useLinkedMyCashbackAccountRows: () => linkedAccounts.rows,
}));

function renderSetup() {
  const panel: ReactElement = createElement(CustomerMyCashbackSetupScreen);
  return render(createElement(ToastProvider, {}, panel));
}

/**
 * #1158 — financial frame moved from Personal Information to MyCashBack Setup,
 * and only renders after an account is linked.
 */
describe("CustomerMyCashbackSetupScreen — financial frame (#1158)", () => {
  beforeEach(() => {
    accountDataSource.current = "backend";
    wallet.netAmountTHB = 85.53;
    wallet.linkedMyCashbackTHB = null;
    linkedAccounts.rows = [{ id: "mc-1", masked: "***1234" }];
  });

  it("given a linked MyCashback balance > sums it into AVAILABLE TO WITHDRAW and splits by source", () => {
    wallet.linkedMyCashbackTHB = 675;

    renderSetup();

    expect(screen.getByText("760.53")).toBeTruthy();
    expect(screen.getByText("MyCashback balance")).toBeTruthy();
    expect(screen.getByText("Subject to withdrawal conditions")).toBeTruthy();
    expect(screen.getByText("MyCashback withdrawal conditions")).toBeTruthy();
    expect(
      screen.getByText(/Have at least 50 THB available in GoGoCash\./),
    ).toBeTruthy();
    expect(screen.getByText("675.00")).toBeTruthy();
    expect(screen.getByText("GoGoCash balance")).toBeTruthy();
    expect(screen.getByText("85.53")).toBeTruthy();
  });

  it("given NO linked account > hides the financial frame", () => {
    linkedAccounts.rows = [];
    wallet.linkedMyCashbackTHB = 675;

    renderSetup();

    expect(screen.queryByText("760.53")).toBeNull();
    expect(screen.queryByText("MyCashback balance")).toBeNull();
    expect(screen.queryByText("MyCashback withdrawal conditions")).toBeNull();
    expect(screen.queryByText("BALANCE BREAKDOWN")).toBeNull();
  });

  it("given a linked account but no MyCashback balance > shows GoGoCash only", () => {
    renderSetup();

    expect(screen.getByText("85.53")).toBeTruthy();
    expect(screen.getByText("MyCashback withdrawal conditions")).toBeTruthy();
    expect(screen.queryByText("MyCashback balance")).toBeNull();
    expect(screen.queryByText("BALANCE BREAKDOWN")).toBeNull();
  });
});
