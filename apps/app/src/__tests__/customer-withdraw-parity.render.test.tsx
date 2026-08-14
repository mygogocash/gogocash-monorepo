import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { isMiniPayRuntimeMock } = vi.hoisted(() => ({
  isMiniPayRuntimeMock: vi.fn(() => false),
}));

// Withdraw renders inside AccountPageShell, whose chrome reaches expo-localization (the
// native `expo` global is absent under happy-dom). Device locale is not under test — stub
// it at the seam (same pattern as customer-wallet.render.test.tsx).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/auth/minipaySiwe", () => ({
  isMiniPayRuntime: isMiniPayRuntimeMock,
}));

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";

function renderWithdrawScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerMoneyActionScreen, { mode: "withdraw" }),
    ),
  );
}

// The Expo /withdraw screen (mode="withdraw") must mirror the web MyWalletWithdraw form step:
// a centered amount with a green underline + "Available Amount", a "Withdrawal Method" + a
// bank selector hydrated from the saved default, "Minimum withdrawal" + "Manage Method", and a
// "Total Withdrawal Amount" breakdown, which now lists only what this
// withdrawal moves: GoGoCash amount / MyCashback amount (when included) /
// Withdraw fee / You will receive. The wallet-describing rows (Active
// Balance, Remaining cashback) were removed deliberately.
// CTA is "Withdraw".
describe("CustomerMoneyActionScreen — withdraw web parity (form step)", () => {
  beforeEach(() => {
    isMiniPayRuntimeMock.mockReturnValue(false);
  });

  it("withdraw form > renders the web Withdraw page copy + structure", () => {
    renderWithdrawScreen();

    // Founder call 2026-08-13: shortened from "Withdraw Your Cashback Earnings". The web
    // app still carries the long version — see withdraw-i18n-a11y-phase5 for why this one
    // lives in the mobile overlay.
    expect(screen.getByText("Withdraw your Cashback")).toBeTruthy();
    expect(screen.getByText("Enter Amount to Withdraw")).toBeTruthy();
    expect(screen.getByText(/Available Amount/)).toBeTruthy();
    expect(screen.getByText("Withdrawal Method")).toBeTruthy();
    expect(screen.getAllByText("Bank Transfer").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Withdrawal Method" })).toBeNull();
    expect(screen.getByTestId("withdraw-method-select").getAttribute("aria-label")).toContain(
      "Bank Transfer",
    );
    // The fixture mirrors a persisted default payout method. The form should
    // hydrate it instead of presenting the selector as missing/invalid.
    // Founder call 2026-08-13: the bar names the ACCOUNT, not just the bank, so an exact
    // "Kasikorn Bank" match no longer holds — the masked tail rides in the same node.
    expect(screen.getByText(/^Kasikorn Bank \*{4}\d{4}$/)).toBeTruthy();
    expect(screen.queryByText("Select your bank")).toBeNull();
    expect(screen.getByText(/Minimum withdrawal/)).toBeTruthy();
    expect(screen.getByText("Manage Method")).toBeTruthy();
    expect(screen.getByText("Total Withdrawal Amount")).toBeTruthy();
    expect(screen.getByText("Withdraw fee")).toBeTruthy();
    expect(screen.getByText("You will receive")).toBeTruthy();
    // The balance rows moved out: "Available Amount" above the form is the
    // only place the wallet itself is stated.
    expect(screen.queryByText("Active Balance")).toBeNull();
    expect(screen.queryByText("Remaining cashback")).toBeNull();
    expect(screen.getByText("Discount code")).toBeTruthy();
    expect(screen.getByText("Optional")).toBeTruthy();
    expect(screen.getByTestId("withdraw-coupon-input")).toBeTruthy();

    // CTA is the web "Withdraw" (was "Confirm & Dispatch").
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
  });

  it("withdraw method > given multiple methods > then restores the interactive selector", () => {
    isMiniPayRuntimeMock.mockReturnValue(true);
    renderWithdrawScreen();

    const methodSelect = screen.getByRole("button", {
      name: "Withdrawal Method",
    });
    fireEvent.click(methodSelect);

    expect(screen.getByRole("button", { name: "Bank Transfer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "MiniPay (Crypto)" })).toBeTruthy();
  });

  it("withdraw form > 'You will receive' reflects the entered amount minus the withdraw fee", () => {
    renderWithdrawScreen();

    const amountInput = screen.getByPlaceholderText("0.00");
    fireEvent.change(amountInput, { target: { value: "1000" } });

    // Withdraw fee is 20.00 → user receives 980.00 THB.
    expect(screen.getByText("980.00 THB")).toBeTruthy();
    // The entered amount is stated as its own line.
    expect(screen.getByText("1,000.00 THB")).toBeTruthy();
    // The after-balance is no longer shown anywhere in the summary.
    expect(screen.queryByText("2,180.24 THB")).toBeNull();
  });

  it("withdraw form > given no amount entered > then 'You will receive' shows 0.00 THB", () => {
    renderWithdrawScreen();

    /*
     * REVERSED by founder call 2026-08-13. This previously asserted an em dash, on the
     * reasoning that an empty form "must not imply a 0.00 payout".
     *
     * That reasoning assumed the dash stood in for an unknown. It does not: the preview is
     * computed on the device from the entered amount, so with nothing entered the payout
     * really is zero and the dash was withholding an answer the screen already had.
     */
    expect(
      screen.getByText("You will receive").parentElement?.textContent,
    ).toContain("0.00 THB");
  });
});
