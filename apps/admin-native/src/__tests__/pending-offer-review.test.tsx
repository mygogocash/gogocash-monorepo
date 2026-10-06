// @vitest-environment happy-dom
import { screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));
let role = "approver";
let writesEnabled = true;
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role, writesEnabled },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import {
  approveOffer,
  describeOfferDecision,
  listPendingOffers,
  rejectOffer,
} from "@admin/api/pendingOfferApi";
import { PendingOfferReviewScreen } from "@admin/screens/PendingOfferReviewScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

// Answered "Partner allows cashback" (#3112), so the API lets it be approved.
const OFFER = {
  _id: "o1",
  name: "Songkran 10%",
  brand_name: "Starbucks",
  cashback_allowed: true,
};
const client = { request } as never;

// The mock is module-level and shared; without this, call indices in one test
// point at calls made by an earlier one.
beforeEach(() => request.mockReset());

describe("pendingOfferApi", () => {
  it("reads the pending queue from the LIST route filtered by status", async () => {
    request.mockResolvedValueOnce({ data: [OFFER], total: 1 });
    await listPendingOffers(client, { page: 0, pageSize: 20, search: "" });

    // There is no GET /admin/offer/pending. Same as the web admin.
    const url = request.mock.calls[0][0] as string;
    expect(url).toContain("/offer/admin?");
    expect(url).toContain("status=pending_review");
    // useListQuery is 0-indexed; the endpoint is 1-indexed.
    expect(url).toContain("page=1");
    // HQ / omitted countrySet does not invent a market filter.
    expect(url).not.toContain("market=");
  });

  it("clamps market onto the pending queue and skips an empty assignment", async () => {
    request.mockResolvedValueOnce({ data: [OFFER], total: 1 });
    await listPendingOffers(
      client,
      { page: 0, pageSize: 20, search: "" },
      ["TH"],
    );
    expect(request).toHaveBeenCalledWith(
      "/offer/admin?status=pending_review&page=1&limit=20&market=TH",
    );

    request.mockClear();
    await expect(
      listPendingOffers(client, { page: 0, pageSize: 20, search: "" }, []),
    ).resolves.toEqual({ rows: [], total: 0 });
    expect(request).not.toHaveBeenCalled();
  });

  it("POSTs to the approve route", async () => {
    request.mockResolvedValueOnce({});
    await approveOffer(client, "o 1/x");

    expect(request).toHaveBeenCalledWith(
      "/admin/offer/o%201%2Fx/approve",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("omits the reason entirely when none is given", async () => {
    request.mockResolvedValueOnce({});
    await rejectOffer(client, "o1");
    expect(JSON.parse(request.mock.calls[0][1].body as string)).toEqual({});

    request.mockResolvedValueOnce({});
    await rejectOffer(client, "o1", "  ");
    // Whitespace is not a reason.
    expect(JSON.parse(request.mock.calls[1][1].body as string)).toEqual({});

    request.mockResolvedValueOnce({});
    await rejectOffer(client, "o1", " duplicate ");
    expect(JSON.parse(request.mock.calls[2][1].body as string)).toEqual({
      reason: "duplicate",
    });
  });
});

describe("describeOfferDecision", () => {
  it("names the offer and brand, never asks 'are you sure'", () => {
    expect(describeOfferDecision("approve", OFFER)).toBe(
      "Publish Songkran 10% (Starbucks) to customers",
    );
    expect(describeOfferDecision("reject", OFFER)).toBe(
      "Reject Songkran 10% (Starbucks)",
    );
  });

  it("falls back to the id rather than rendering 'undefined'", () => {
    expect(describeOfferDecision("approve", { _id: "o1" })).toBe(
      "Publish o1 to customers",
    );
  });
});

describe("PendingOfferReviewScreen", () => {
  it("is ported", () => {
    expect(
      SCREEN_REGISTRY.find((e) => e.route === "/brands/pending/[id]")?.status,
    ).toBe("ported");
  });

  it("does NOT publish on a single tap", async () => {
    request.mockResolvedValueOnce({ data: [OFFER], total: 1 });
    render(<PendingOfferReviewScreen />);
    await waitFor(() => expect(screen.getByText(/Songkran/)).toBeTruthy());

    const approve = screen
      .getAllByRole("button")
      .find((b) => b.textContent === "Approve")!;
    request.mockClear();
    approve.click();

    // The confirmation appears; nothing is sent.
    await waitFor(() =>
      expect(screen.getByText(/Publish Songkran/)).toBeTruthy(),
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("publishes only after the confirmation is accepted", async () => {
    request.mockResolvedValueOnce({ data: [OFFER], total: 1 });
    render(<PendingOfferReviewScreen />);
    await waitFor(() => expect(screen.getByText(/Songkran/)).toBeTruthy());

    screen
      .getAllByRole("button")
      .find((b) => b.textContent === "Approve")!
      .click();
    await waitFor(() =>
      expect(screen.getByText(/Publish Songkran/)).toBeTruthy(),
    );

    request.mockClear();
    request.mockResolvedValue({ data: [], total: 0 });
    screen
      .getAllByRole("button")
      .find((b) => b.textContent === "Save")!
      .click();

    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([url, init]) =>
            String(url).includes("/approve") && init?.method === "POST",
        ),
      ).toBe(true),
    );
  });

  it("warns that customers see it immediately", async () => {
    request.mockResolvedValueOnce({ data: [OFFER], total: 1 });
    render(<PendingOfferReviewScreen />);
    await waitFor(() => expect(screen.getByText(/Songkran/)).toBeTruthy());

    screen
      .getAllByRole("button")
      .find((b) => b.textContent === "Approve")!
      .click();
    // The consequence a reviewer would not infer from "Publish X".
    await waitFor(() =>
      expect(screen.getByText(/see this offer immediately/)).toBeTruthy(),
    );
  });

  it("puts Reject before Approve, so a mistap is the cheaper one", async () => {
    request.mockResolvedValueOnce({ data: [OFFER], total: 1 });
    render(<PendingOfferReviewScreen />);
    await waitFor(() => expect(screen.getByText(/Songkran/)).toBeTruthy());

    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Reject",
      "Approve",
    ]);
  });

  // #3112: the API refuses (409) to approve an offer whose "Partner allows
  // cashback" is unanswered, and native has no Yes/No to answer it with. So
  // Approve is off with the web admin's reason instead of failing on Save.
  it.each([
    ["null (a new partner offer)", { cashback_allowed: null }],
    ["missing (an offer from before the question)", {}],
  ])(
    "given an offer whose cashback answer is %s > then Approve is off with the reason and opens no confirmation",
    async (_label, answer) => {
      request.mockResolvedValueOnce({
        data: [{ _id: "o2", name: "Shopee KOL", ...answer }],
        total: 1,
      });
      render(<PendingOfferReviewScreen />);
      await waitFor(() => expect(screen.getByText(/Shopee KOL/)).toBeTruthy());

      const approve = screen
        .getAllByRole("button")
        .find((b) => b.textContent === "Approve") as HTMLButtonElement;
      expect(approve.disabled).toBe(true);
      expect(
        screen.getByText("Answer “Partner allows cashback” before approving."),
      ).toBeTruthy();

      request.mockClear();
      approve.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByText(/Publish Shopee KOL/)).toBeNull();
      expect(request).not.toHaveBeenCalled();
      // Reject still works: it is not a go-live write.
      const reject = screen
        .getAllByRole("button")
        .find((b) => b.textContent === "Reject") as HTMLButtonElement;
      expect(reject.disabled).toBe(false);
    },
  );

  it("given an offer answered No > then Approve stays on and shows no reason", async () => {
    request.mockResolvedValueOnce({
      data: [{ ...OFFER, cashback_allowed: false }],
      total: 1,
    });
    render(<PendingOfferReviewScreen />);
    await waitFor(() => expect(screen.getByText(/Songkran/)).toBeTruthy());

    const approve = screen
      .getAllByRole("button")
      .find((b) => b.textContent === "Approve") as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    expect(screen.queryByText(/Partner allows cashback/)).toBeNull();
  });

  it("hides approval from a role that cannot use it", async () => {
    role = "viewer";
    request.mockResolvedValueOnce({ data: [OFFER], total: 1 });
    render(<PendingOfferReviewScreen />);
    await waitFor(() =>
      expect(screen.getByText(/cannot approve offers/)).toBeTruthy(),
    );
    // The server refuses a viewer too. Offering the button anyway is how a 403
    // starts reading as a broken app.
    expect(screen.queryByText("Approve")).toBeNull();
    role = "approver";
  });
});
