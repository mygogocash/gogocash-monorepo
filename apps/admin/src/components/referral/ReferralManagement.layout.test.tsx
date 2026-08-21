// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getReferralConfig: vi.fn(),
  getReferrals: vi.fn(),
  getReferralTree: vi.fn(),
  putReferralApprove: vi.fn(),
  putReferralConfig: vi.fn(),
  putReferralReject: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import ReferralManagement from "./ReferralManagement";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ReferralManagement />
    </QueryClientProvider>,
  );
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  api.getReferralConfig.mockResolvedValue({
    referrerRewardType: "fixed",
    referrerRewardValue: 50,
    refereeBonus: 20,
    minTransactionAmount: 100,
    rewardExpiryDays: 30,
    maxReferralsPerUser: null,
  });
  api.getReferrals.mockResolvedValue({
    data: [
      {
        id: "ref-1",
        referrerId: "u-1",
        referrerName: "Somchai",
        referrerEmail: "somchai@example.com",
        refereeId: "u-2",
        refereeName: "Nok",
        refereeEmail: "nok@example.com",
        date: "2026-07-01T00:00:00.000Z",
        status: "pending",
        referrerRewardPaid: 0,
        refereeRewardPaid: 0,
        qualifyingTransactionId: null,
      },
    ],
    page: 1,
    totalPages: 1,
    total: 1,
    limit: 10,
  });
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("ReferralManagement list layout", () => {
  it("given a phone-width container > then each referral is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Somchai")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Referrer" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("given a phone-width container > then the card Actions menu has View Tree, Approve, and Reject", async () => {
    const user = userEvent.setup();
    setViewport(800);
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Actions" }));
    expect(
      screen.getByRole("menuitem", { name: "View Tree" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Approve" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Reject" }),
    ).toBeInTheDocument();
  });

  it("given a phone-width container > when Approve is chosen > then the same approve call is made", async () => {
    const user = userEvent.setup();
    setViewport(800);
    renderTable();
    await user.click(await screen.findByRole("button", { name: "Actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Approve" }));
    await waitFor(() => {
      expect(api.putReferralApprove).toHaveBeenCalled();
    });
    expect(api.putReferralApprove.mock.calls[0]?.[0]).toBe("ref-1");
  });
});
