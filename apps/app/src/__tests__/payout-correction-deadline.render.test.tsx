import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * #3473: the correction panel states the last day the member can update their
 * bank details, the day their notice states, and only for a request on hold.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.example.com",
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "customer-1",
    access_token: "private-backend-jwt",
  }),
}));

import { PayoutDetailCorrectionPanel } from "@mobile/components/PayoutDetailCorrectionPanel";
import type { AwaitingPayoutCorrection } from "@mobile/withdraw/payoutDetailCorrection";

const DEADLINE_LINE =
  "Update your bank details by 24 Nov 2026. If they are not updated in time, the request ends and the full amount, including the fee, goes back to your balance.";

const row = (
  overrides: Partial<AwaitingPayoutCorrection>,
): AwaitingPayoutCorrection => ({
  accountName: "Somchai",
  accountNumber: "12345678",
  amountNet: 500,
  bankName: "KBank",
  currency: "THB",
  fields: ["account_number"],
  id: "w-hold",
  note: "",
  returned: false,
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

describe("PayoutDetailCorrectionPanel deadline (#3473)", () => {
  it("given a hold with a stored deadline > then it states the last day", () => {
    renderPanel([row({ expiresAt: "2026-11-24T17:00:00.000Z" })]);

    expect(
      screen.getByTestId("payout-detail-correction-deadline").textContent,
    ).toBe(DEADLINE_LINE);
  });

  it("given a hold with no deadline yet > then no date line", () => {
    renderPanel([row({})]);

    expect(screen.getByText("Update your bank details")).toBeTruthy();
    expect(
      screen.queryByTestId("payout-detail-correction-deadline"),
    ).toBeNull();
  });

  it("given a returned transfer > then no date line, even if a deadline came with it", () => {
    renderPanel([
      row({ returned: true, expiresAt: "2026-11-24T17:00:00.000Z" }),
    ]);

    expect(
      screen.queryByTestId("payout-detail-correction-deadline"),
    ).toBeNull();
  });
});
