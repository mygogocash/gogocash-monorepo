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
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MemberOpenClaims,
  MemberResolvedClaims,
  OPEN_CLAIM_STATUSES,
  RESOLVED_CLAIM_STATUSES,
} from "./MemberMissingClaims";

const api = vi.hoisted(() => ({
  getMissingOrders: vi.fn(),
  putMissingOrderSubmit: vi.fn(),
}));
vi.mock("@/lib/api/adminModulesApi", () => api);

const USER_ID = "507f1f77bcf86cd799439011";

const claim = {
  id: "claim-1",
  userId: USER_ID,
  userName: "Claim Seeker",
  email: null,
  phone: null,
  merchantId: "offer-1",
  merchantName: "Shopee",
  offerSource: "involve",
  providerOfferId: 5031,
  orderId: "ORDER-9",
  orderAmount: 1299.5,
  currency: "THB",
  purchaseDate: "2026-07-01T00:00:00.000Z",
  expectedCashback: null,
  overrideCashback: null,
  submittedDate: "2026-07-02T00:00:00.000Z",
  remarks: "",
  status: "pending" as const,
  assignedTo: null,
  evidence: [],
  notes: [],
  resolutionNote: null,
  rejectionReason: null,
  resolvedAt: null,
  schemaVersion: 2,
  partnerTracking: null,
  partnerSubmittedAt: null,
  partnerSubmittedByName: null,
  partnerSubmittedTo: null,
};

function page(rows: unknown[]) {
  return { data: rows, page: 1, limit: 50, total: rows.length, totalPages: 1 };
}

function renderWithClient(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("MemberOpenClaims (#3481)", () => {
  it("reads only this member's New and Submitted claims, in one call", async () => {
    api.getMissingOrders.mockResolvedValue(page([]));
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    await screen.findByText("No open claims.");
    expect(api.getMissingOrders).toHaveBeenCalledTimes(1);
    expect(api.getMissingOrders).toHaveBeenCalledWith({
      userId: USER_ID,
      status: "pending,under_review",
      page: 1,
      limit: 50,
    });
    expect(OPEN_CLAIM_STATUSES).toBe("pending,under_review");
  });

  it("loading > says it is loading", () => {
    api.getMissingOrders.mockReturnValue(new Promise(() => {}));
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    expect(screen.getByText("Loading claims…")).toBeTruthy();
  });

  it("error > shows the API's message with a retry, not an empty list", async () => {
    api.getMissingOrders.mockRejectedValue({
      response: { data: { message: "Missing orders are unavailable" } },
    });
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load this member's claims");
    expect(alert.textContent).toContain("Missing orders are unavailable");
    expect(screen.queryByText("No open claims.")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("Submitted > shows who sent it and when, with no Submit button", async () => {
    api.getMissingOrders.mockResolvedValue(
      page([
        {
          ...claim,
          status: "under_review",
          partnerSubmittedAt: "2026-07-03T03:20:00.000Z",
          partnerSubmittedByName: "Ploy",
          partnerSubmittedTo: "Involve Asia",
        },
      ]),
    );
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    const row = (await screen.findByText("ORDER-9")).closest("li")!;
    expect(row.textContent).toContain("sent to partner");
    expect(row.textContent).toContain("Sent to Involve Asia");
    expect(row.textContent).toContain("by Ploy");
    expect(row.textContent).toMatch(/03\/07\/2026/);
    expect(
      within(row).queryByRole("button", { name: "Submit to partner" }),
    ).toBeNull();
  });

  it("New > Submit to partner sends the claim and reads the list again", async () => {
    api.getMissingOrders
      .mockResolvedValueOnce(page([claim]))
      .mockResolvedValueOnce(
        page([
          {
            ...claim,
            status: "under_review",
            partnerSubmittedAt: "2026-07-03T03:20:00.000Z",
            partnerSubmittedByName: "Ploy",
          },
        ]),
      );
    api.putMissingOrderSubmit.mockResolvedValue({
      ...claim,
      status: "under_review",
    });
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Submit to partner" }),
    );

    await waitFor(() => {
      expect(api.putMissingOrderSubmit).toHaveBeenCalledWith("claim-1");
    });
    expect(await screen.findByText(/by Ploy/)).toBeTruthy();
    expect(api.getMissingOrders).toHaveBeenCalledTimes(2);
  });

  it("New > an already-tracked order shows the API's 409 message as is and stays New", async () => {
    api.getMissingOrders.mockResolvedValue(page([claim]));
    api.putMissingOrderSubmit.mockRejectedValue({
      response: {
        status: 409,
        data: {
          message:
            "This order is already tracked as conversion 676970821 (approved). Do not send it to the partner again.",
        },
      },
    });
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Submit to partner" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "This order is already tracked as conversion 676970821 (approved). Do not send it to the partner again.",
    );
    expect(screen.getByText("new")).toBeTruthy();
    expect(api.getMissingOrders).toHaveBeenCalledTimes(1);
  });

  it("New > a claim with no partner found cannot be submitted", async () => {
    api.getMissingOrders.mockResolvedValue(
      page([
        {
          ...claim,
          partnerTracking: {
            found: false,
            partnerFrom: null,
            partner: null,
            partnerSource: null,
            programme: null,
            providerOfferId: null,
            lastTapAt: null,
            tapCount: 0,
            programmeTaps: [],
          },
        },
      ]),
    );
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    const button = (await screen.findByRole("button", {
      name: "Submit to partner",
    })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("offers no approve, reject, pay or credit action", async () => {
    api.getMissingOrders.mockResolvedValue(
      page([claim, { ...claim, id: "claim-2", status: "under_review" }]),
    );
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    await screen.findAllByText("ORDER-9");
    const labels = screen
      .getAllByRole("button")
      .map((button) => button.textContent?.trim());
    expect(labels).toEqual(["Submit to partner"]);
  });

  it("links each claim to its detail on the Missing conversions page", async () => {
    api.getMissingOrders.mockResolvedValue(page([claim]));
    renderWithClient(<MemberOpenClaims userId={USER_ID} />);

    const link = await screen.findByRole("link", { name: "ORDER-9" });
    expect(link.getAttribute("href")).toBe("/missing-orders?claim=claim-1");
  });
});

describe("MemberResolvedClaims (#3481)", () => {
  it("reads the member's approved and rejected claims and tags each Claim", async () => {
    api.getMissingOrders.mockResolvedValue(
      page([
        { ...claim, id: "claim-3", status: "approved", orderId: "ORDER-3" },
        { ...claim, id: "claim-4", status: "rejected", orderId: "ORDER-4" },
      ]),
    );
    renderWithClient(<MemberResolvedClaims userId={USER_ID} />);

    const approved = (await screen.findByText("ORDER-3")).closest("li")!;
    expect(within(approved).getByText("Claim")).toBeTruthy();
    expect(within(approved).getByText("approved")).toBeTruthy();
    const rejected = screen.getByText("ORDER-4").closest("li")!;
    expect(within(rejected).getByText("rejected")).toBeTruthy();
    expect(api.getMissingOrders).toHaveBeenCalledWith({
      userId: USER_ID,
      status: "approved,rejected",
      page: 1,
      limit: 50,
    });
    expect(RESOLVED_CLAIM_STATUSES).toBe("approved,rejected");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("adds nothing when the member has no resolved claims", async () => {
    api.getMissingOrders.mockResolvedValue(page([]));
    const view = renderWithClient(<MemberResolvedClaims userId={USER_ID} />);

    await waitFor(() => expect(api.getMissingOrders).toHaveBeenCalled());
    expect(view.container.textContent).toBe("");
  });

  it("error > says the resolved claims could not be loaded", async () => {
    api.getMissingOrders.mockRejectedValue(new Error("offline"));
    renderWithClient(<MemberResolvedClaims userId={USER_ID} />);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Could not load this member's resolved claims",
    );
  });
});
