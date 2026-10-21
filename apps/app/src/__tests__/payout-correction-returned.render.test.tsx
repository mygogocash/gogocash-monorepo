import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #3113: a transfer the bank sent back opens the SAME correction panel as an
 * identifier hold, but the money is not reserved any more (full refund), so
 * the panel must not say "Your cash stays reserved" or promise a transfer.
 */
const backend = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => backend,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "customer-1",
    access_token: "private-backend-jwt",
  }),
}));

vi.mock("@mobile/account/invalidateCustomerWalletQueries", () => ({
  invalidateCustomerWalletQueries: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@mobile/withdraw/playIntegrity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/withdraw/playIntegrity")>()),
  getPlayIntegrityHeaders: vi.fn().mockResolvedValue({ headers: {} }),
  maybeShowPlayIntegrityRemediation: vi.fn(),
}));

import { ApiError } from "@mobile/api/client";
import { PayoutDetailCorrectionPanel } from "@mobile/components/PayoutDetailCorrectionPanel";
import type { AwaitingPayoutCorrection } from "@mobile/withdraw/payoutDetailCorrection";

const HOLD_BODY =
  "This withdrawal is waiting because the bank details look wrong. Your cash stays reserved.";
const RETURNED_BODY =
  "Your bank sent back a withdrawal. The full amount, including the fee, is back in your balance. Update your bank details before you withdraw again.";

const row = (
  overrides: Partial<AwaitingPayoutCorrection>,
): AwaitingPayoutCorrection => ({
  accountName: "Somchai",
  accountNumber: "12345678",
  amountNet: 500,
  bankName: "KBank",
  currency: "THB",
  fields: ["account_number"],
  id: "w-ret",
  note: "",
  returned: true,
  ...overrides,
});

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

function renderPanel(rows: AwaitingPayoutCorrection[]) {
  return render(
    createElement(
      wrapper,
      null,
      createElement(PayoutDetailCorrectionPanel, { rows }),
    ),
  );
}

beforeEach(() => {
  backend.patch.mockReset();
});

describe("PayoutDetailCorrectionPanel for a returned transfer (#3113)", () => {
  it("explains the full refund and never says the cash is reserved", () => {
    renderPanel([row({})]);

    expect(screen.getByText("Update your bank details")).toBeTruthy();
    expect(screen.getByText(RETURNED_BODY)).toBeTruthy();
    expect(screen.queryByText(HOLD_BODY)).toBeNull();
  });

  it("after the fix > says the member can withdraw again, not that a transfer is coming", async () => {
    backend.patch.mockResolvedValue({
      data: {
        method_updated: true,
        updated: 0,
        returned_fixed: 1,
        withdraw_ids: ["w-ret"],
      },
      message: "Payout details updated",
      status: "success",
    });
    renderPanel([row({})]);

    fireEvent.change(screen.getByLabelText("Bank account number"), {
      target: { value: "99887766" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save updated bank details" }),
    );

    expect(
      await screen.findByText("Bank details updated. You can withdraw again."),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "Bank details updated. We will transfer your cash shortly.",
      ),
    ).toBeNull();
  });

  // The API refuses a correction it cannot pin to one account (returns to
  // several accounts, nothing naming one). The generic "try again" would
  // loop the member forever; the copy names the way out instead.
  it("when returns to several accounts make the fix ambiguous > points the member to Payout Methods or support", async () => {
    backend.patch.mockRejectedValue(
      new ApiError(
        "Transfers to more than one of your bank accounts came back. Update each account from your saved payout methods.",
        409,
        "PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS",
      ),
    );
    renderPanel([row({}), row({ id: "w-ret-2", accountNumber: "55556666" })]);

    fireEvent.change(screen.getByLabelText("Bank account number"), {
      target: { value: "99887766" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save updated bank details" }),
    );

    expect(
      await screen.findByText(
        "Transfers to more than one of your bank accounts came back. Fix each account in Payout Methods, or contact support.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("Could not update bank details. Please try again."),
    ).toBeNull();
  });

  // Two refusals a retry of the same panel cannot fix: the corrected account
  // has its own unfixed returned transfer, or it is already saved as another
  // payout method. Each gets the copy the withdraw and payout-method screens
  // already show for it.
  it.each([
    [
      "PAYOUT_ACCOUNT_RETURNED",
      "Your bank returned the last transfer to this account. Update your bank details, or withdraw to a different account.",
    ],
    [
      "WITHDRAW_METHOD_DUPLICATE",
      "This withdrawal method is already saved. Edit the existing method or use a different account.",
    ],
  ])(
    "when the API refuses with %s > shows its own copy instead of the generic retry",
    async (code, copy) => {
      backend.patch.mockRejectedValue(new ApiError("Conflict", 409, code));
      renderPanel([row({})]);

      fireEvent.change(screen.getByLabelText("Bank account number"), {
        target: { value: "99887766" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Save updated bank details" }),
      );

      expect(await screen.findByText(copy)).toBeTruthy();
      expect(
        screen.queryByText("Could not update bank details. Please try again."),
      ).toBeNull();
    },
  );

  it("when any other refusal comes back > keeps the generic retry copy", async () => {
    backend.patch.mockRejectedValue(
      new ApiError("Conflict", 409, "SOMETHING_ELSE"),
    );
    renderPanel([row({})]);

    fireEvent.change(screen.getByLabelText("Bank account number"), {
      target: { value: "99887766" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save updated bank details" }),
    );

    expect(
      await screen.findByText(
        "Could not update bank details. Please try again.",
      ),
    ).toBeTruthy();
  });

  it("with a hold and a return together > keeps the hold's reserved-cash copy too", () => {
    renderPanel([row({ id: "hold", returned: false }), row({})]);

    expect(screen.getByText(HOLD_BODY)).toBeTruthy();
    expect(screen.getByText(RETURNED_BODY)).toBeTruthy();
  });
});
