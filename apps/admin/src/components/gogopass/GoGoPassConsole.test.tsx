// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getGoGoPassSummary: vi.fn(),
  getGoGoPassMembers: vi.fn(),
  getGoGoPassStaleVerification: vi.fn(),
  getGoGoPassLedger: vi.fn(),
  getGoGoPassInboxFailures: vi.fn(),
  getGoGoPassRedemptions: vi.fn(),
}));

vi.mock("@/lib/api/gogopassConsoleApi", () => api);

import GoGoPassConsole from "./GoGoPassConsole";

const USER = "0123456789abcdef01234567";

function pageOf<T>(data: T[]) {
  return { data, page: 1, limit: 20, total: data.length, totalPages: 1 };
}

const member = {
  membershipId: "m1",
  userId: USER,
  email: "somchai@example.com",
  username: "Somchai",
  status: "active",
  providerStatus: "grace_period",
  store: "play_store",
  productId: "gogopass_monthly_thb_v2",
  environment: "production",
  periodType: "trial",
  willRenew: true,
  startDate: "2026-09-01T00:00:00.000Z",
  endDate: "2026-10-01T00:00:00.000Z",
  originalPurchaseAt: "2026-09-01T00:00:00.000Z",
  lastVerifiedAt: "2026-09-25T00:00:00.000Z",
  benefitsTerminatedAt: null,
  verificationStale: true,
};

function renderConsole() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <GoGoPassConsole />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getGoGoPassSummary.mockResolvedValue({
    members: { active: 12, cancelled: 3, expired: 4 },
    staleVerification: 1,
    inboxFailures: { failed: 2, unmatched: 1, stuck: 0 },
    generatedAt: "2026-09-27T05:00:00.000Z",
  });
  api.getGoGoPassMembers.mockResolvedValue(pageOf([member]));
  api.getGoGoPassStaleVerification.mockResolvedValue(pageOf([member]));
  api.getGoGoPassLedger.mockResolvedValue(
    pageOf([
      {
        id: "l1",
        eventType: "refund",
        providerEventType: "CANCELLATION",
        store: "app_store",
        storeTransactionId: "2000000123",
        originalTransactionId: "2000000100",
        productId: "gogopass_monthly_thb_v2",
        newProductId: null,
        periodType: "normal",
        environment: "production",
        priceMinor: -4900,
        currency: "THB",
        reason: "customer_support",
        purchasedAt: null,
        expiresAt: null,
        observedAt: "2026-09-10T00:00:00.000Z",
        receivedAt: "2026-09-10T00:00:01.000Z",
        userId: null,
      },
    ]),
  );
  api.getGoGoPassInboxFailures.mockResolvedValue(
    pageOf([
      {
        id: "i1",
        eventId: "evt-9",
        eventType: "RENEWAL",
        kind: "failed",
        inboxStatus: "failed",
        failureCode: "ServiceUnavailableException",
        receivedAt: "2026-09-26T00:00:00.000Z",
        updatedAt: "2026-09-26T00:01:00.000Z",
        processingStartedAt: null,
        processingExpiresAt: null,
      },
    ]),
  );
  api.getGoGoPassRedemptions.mockResolvedValue(
    pageOf([
      {
        id: "r1",
        userId: USER,
        membershipId: "m1",
        withdrawId: "w1",
        benefitKey: "withdraw_fee_waiver_v1",
        slot: 1,
        periodStart: "2026-09-01T00:00:00.000Z",
        periodEnd: "2026-10-01T00:00:00.000Z",
        baseFeeMinor: 2550,
        discountMinor: 2000,
        finalFeeMinor: 550,
        satangSource: "derived",
        policyVersion: "gogopass-v1",
        createdAt: "2026-09-05T00:00:00.000Z",
      },
    ]),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("GoGoPassConsole", () => {
  it("says it is read-only and offers no action that could change a member or a charge", async () => {
    renderConsole();
    expect(await screen.findByText("Somchai")).toBeInTheDocument();
    expect(screen.getByText(/Read-only/)).toBeInTheDocument();
    for (const name of [/delete/i, /edit/i, /save/i, /refund/i, /cancel/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("shows the summary counts at a glance", async () => {
    renderConsole();
    const summary = await screen.findByRole("region", {
      name: "GoGoPass at a glance",
    });
    await waitFor(() => {
      expect(within(summary).getByText("12")).toBeInTheDocument();
    });
    expect(within(summary).getByText("Webhook failures")).toBeInTheDocument();
    expect(within(summary).getByText("3")).toBeInTheDocument();
  });

  it("lists members with store, trial, grace and stale verification in plain words", async () => {
    renderConsole();
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Somchai")).toBeInTheDocument();
    expect(within(table).getByText("Google Play")).toBeInTheDocument();
    expect(within(table).getByText(/Trial/)).toBeInTheDocument();
    expect(within(table).getByText(/Grace period/)).toBeInTheDocument();
    expect(within(table).getByText("Not verified in 24h")).toBeInTheDocument();
    expect(
      within(table).getByRole("link", { name: /Somchai/ }),
    ).toHaveAttribute("href", `/withdraw/${USER}?tab=subscription`);
  });

  it("filters members by status without sending empty filters", async () => {
    renderConsole();
    await screen.findByText("Somchai");
    fireEvent.change(screen.getByLabelText("Member status"), {
      target: { value: "cancelled" },
    });
    await waitFor(() => {
      expect(api.getGoGoPassMembers).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, status: "cancelled" }),
      );
    });
  });

  it("shows ledger amounts as signed baht from integer satang", async () => {
    renderConsole();
    await screen.findByText("Somchai");
    fireEvent.click(screen.getByRole("tab", { name: "Billing ledger" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("-49.00 THB")).toBeInTheDocument();
    expect(within(table).getByText("Refund")).toBeInTheDocument();
    expect(within(table).getByText("Not linked")).toBeInTheDocument();
  });

  it("shows webhook failures with the recorded error class", async () => {
    renderConsole();
    await screen.findByText("Somchai");
    fireEvent.click(screen.getByRole("tab", { name: "Webhook failures" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("evt-9")).toBeInTheDocument();
    expect(
      within(table).getByText("ServiceUnavailableException"),
    ).toBeInTheDocument();
  });

  it("shows waiver redemptions and says when an amount came from legacy fields", async () => {
    renderConsole();
    await screen.findByText("Somchai");
    fireEvent.click(screen.getByRole("tab", { name: "Waiver redemptions" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("25.50 THB")).toBeInTheDocument();
    expect(within(table).getByText("20.00 THB")).toBeInTheDocument();
    expect(within(table).getByText("5.50 THB")).toBeInTheDocument();
    expect(within(table).getByText("1 of 2")).toBeInTheDocument();
    expect(within(table).getByText(/legacy amounts/i)).toBeInTheDocument();
  });

  it("shows stale verification with what it means for the member", async () => {
    renderConsole();
    await screen.findByText("Somchai");
    fireEvent.click(screen.getByRole("tab", { name: "Stale verification" }));
    expect(
      await screen.findByText(
        /benefits pause until the next successful check/i,
      ),
    ).toBeInTheDocument();
    expect(api.getGoGoPassStaleVerification).toHaveBeenCalled();
  });

  it("surfaces the API's own reason when access is refused", async () => {
    api.getGoGoPassMembers.mockRejectedValue({
      response: {
        data: {
          message:
            "The GoGoPass billing console is for HQ admins. Ask an administrator if you need access.",
        },
      },
    });
    renderConsole();
    expect(
      await screen.findByText(/for HQ admins\. Ask an administrator/),
    ).toBeInTheDocument();
  });

  it("says so plainly when there is nothing to show", async () => {
    api.getGoGoPassMembers.mockResolvedValue(pageOf([]));
    renderConsole();
    expect(
      await screen.findByText("No GoGoPass members match."),
    ).toBeInTheDocument();
  });
});
