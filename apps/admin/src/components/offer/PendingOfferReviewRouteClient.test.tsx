// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { PendingOfferReviewPage } from "./PendingOfferReviewContent";

const mocks = vi.hoisted(() => ({
  getOffers: vi.fn(),
  approveOffer: vi.fn(),
  rejectOffer: vi.fn(),
  countrySet: "all" as "all" | readonly string[],
  push: vi.fn(),
  lastPageProps: null as ComponentProps<typeof PendingOfferReviewPage> | null,
  apiRole: "approver" as string | undefined,
  brandsManage: true,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getOffers: mocks.getOffers,
    approveOffer: mocks.approveOffer,
    rejectOffer: mocks.rejectOffer,
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: mocks.countrySet,
    apiRole: mocks.apiRole,
    can: (permission: string) =>
      permission !== "brands:manage" || mocks.brandsManage,
    isHq: mocks.countrySet === "all",
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: () => null,
}));

vi.mock("./PendingOfferReviewContent", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./PendingOfferReviewContent")>();
  return {
    PendingOfferReviewPage: (
      props: ComponentProps<typeof PendingOfferReviewPage>,
    ) => {
      mocks.lastPageProps = props;
      return (
        <div data-testid="pending-review-page">
          <actual.PendingOfferReviewPage {...props} />
        </div>
      );
    },
  };
});

// `reject` calls `toast(...)` directly for its custom icon, while `approve`
// calls `toast.success(...)`. A plain object mock throws on the first, which
// aborts onSuccess before it can navigate.
vi.mock("react-hot-toast", () => {
  const toast = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  });
  return { default: toast };
});

import PendingOfferReviewRouteClient from "./PendingOfferReviewRouteClient";

function renderPending(offerId = "o1") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PendingOfferReviewRouteClient offerId={offerId} />
    </QueryClientProvider>,
  );
}

describe("PendingOfferReviewRouteClient geo clamp", () => {
  beforeEach(() => {
    mocks.getOffers.mockReset();
    mocks.countrySet = "all";
    mocks.apiRole = "approver";
    mocks.brandsManage = true;
    mocks.getOffers.mockResolvedValue({
      data: [{ _id: "o1", offer_name: "Shopee TH" }],
    });
  });

  it("loads the pending queue without inventing a market filter", async () => {
    renderPending();
    await waitFor(() =>
      expect(mocks.getOffers).toHaveBeenCalledWith({
        status: "pending_review",
        limit: 200,
      }),
    );
    expect(
      await screen.findByTestId("pending-review-page"),
    ).toBeInTheDocument();
  });

  it("does not fetch when the country assignment is empty", async () => {
    mocks.countrySet = [];
    renderPending();
    await screen.findByText(/no longer in the queue/i);
    expect(mocks.getOffers).not.toHaveBeenCalled();
  });

  it("still fetches for a country assignment and does not send market", async () => {
    mocks.countrySet = ["TH"];
    renderPending();
    await waitFor(() =>
      expect(mocks.getOffers).toHaveBeenCalledWith({
        status: "pending_review",
        limit: 200,
      }),
    );
    expect(mocks.getOffers.mock.calls[0]?.[0]).not.toHaveProperty("market");
  });
});

/**
 * #2263 — leaving the review screen must land back on the awaiting-review
 * queue, not the whole catalogue.
 *
 * The offers ops-alert is a batch: it names several brands at once. A deep link
 * that only survives the first offer reinstates the hand-search the alert exists
 * to remove for every offer after it.
 */
describe("PendingOfferReviewRouteClient exit path", () => {
  beforeEach(() => {
    // This file has no global RTL cleanup, so a previous test's tree is still
    // mounted; querying the DOM here would read the stale one.
    cleanup();
    mocks.push.mockReset();
    mocks.lastPageProps = null;
    mocks.countrySet = "all";
    mocks.apiRole = "approver";
    mocks.brandsManage = true;
    mocks.approveOffer.mockReset();
    mocks.rejectOffer.mockReset();
    mocks.getOffers.mockReset().mockResolvedValue({
      data: [
        {
          _id: "o1",
          offer_id: 1,
          offer_name: "Merchant One",
          offer_name_display: "Merchant One",
          status: "pending_review",
          countries: "Thailand",
        },
      ],
      total: 1,
    });
  });

  it("returns to the awaiting-review queue on close, keeping the batch in view", async () => {
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    mocks.lastPageProps!.onClose();

    expect(mocks.push).toHaveBeenCalledWith("/brands?status=pending_review");
  });

  // Approve and reject are the exits an operator working a batch actually
  // takes; close is the one that changes nothing.
  it("returns to the queue after approving", async () => {
    mocks.approveOffer.mockResolvedValue({ ok: true });
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    act(() => mocks.lastPageProps!.onCashbackAllowedChange?.(true));
    mocks.lastPageProps!.onApprove(mocks.lastPageProps!.offer);

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/brands?status=pending_review"),
    );
  });

  // #3112: the answer picked on this page is sent with the approval, and an
  // unanswered programme is never sent for approval at all.
  it("sends the picked cashback answer with the approval", async () => {
    mocks.approveOffer.mockResolvedValue({ ok: true });
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    act(() => mocks.lastPageProps!.onCashbackAllowedChange?.(false));
    await waitFor(() =>
      expect(mocks.lastPageProps!.cashbackAllowed).toBe(false),
    );
    act(() => mocks.lastPageProps!.onApprove(mocks.lastPageProps!.offer));

    await waitFor(() =>
      expect(mocks.approveOffer).toHaveBeenCalledWith("o1", false),
    );
  });

  it("does not approve while the cashback question is unanswered", async () => {
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    expect(mocks.lastPageProps!.cashbackAllowed).toBeNull();
    act(() => mocks.lastPageProps!.onApprove(mocks.lastPageProps!.offer));

    expect(mocks.approveOffer).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        "Answer “Partner allows cashback” before approving.",
        { selector: "[role=alert]" },
      ),
    ).toBeInTheDocument();
  });

  it("returns to the queue after rejecting", async () => {
    mocks.rejectOffer.mockResolvedValue({ ok: true });
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    act(() => mocks.lastPageProps!.onReject(mocks.lastPageProps!.offer));
    fireEvent.change(screen.getByLabelText("Rejection reason"), {
      target: { value: "  Not available in our market  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject brand" }));

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/brands?status=pending_review"),
    );
    expect(mocks.rejectOffer).toHaveBeenCalledWith(
      "o1",
      "Not available in our market",
    );
  });

  it("requires a nonblank reason and lets the admin cancel without rejecting", async () => {
    renderPending();
    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    act(() => mocks.lastPageProps!.onReject(mocks.lastPageProps!.offer));
    const submit = screen.getByRole("button", { name: "Reject brand" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Rejection reason"), {
      target: { value: "   " },
    });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Rejection reason")).not.toBeInTheDocument();
    expect(mocks.rejectOffer).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("keeps the reason and shows the API error when rejection fails", async () => {
    mocks.rejectOffer.mockRejectedValue({
      response: { data: { message: "Offer is outside your country scope" } },
    });
    renderPending();
    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    act(() => mocks.lastPageProps!.onReject(mocks.lastPageProps!.offer));
    fireEvent.change(screen.getByLabelText("Rejection reason"), {
      target: { value: "Not suitable" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject brand" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Offer is outside your country scope",
    );
    expect(screen.getByLabelText("Rejection reason")).toHaveValue(
      "Not suitable",
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("shows the partner name and makes approval-only and the setup link explicit", async () => {
    mocks.getOffers.mockResolvedValue({
      data: [{ _id: "o1", partner_display_name: "Big C (TH)", disabled: true }],
    });
    renderPending();
    await screen.findByTestId("pending-review-page");
    expect(screen.getAllByText("Big C (TH)").length).toBeGreaterThan(0);
    expect(screen.getByText(/Approval does not publish/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open brand setup" }),
    ).toHaveAttribute("href", "/brands/o1");
    // #3112 wins over "Approve only": it stays off until "Partner allows
    // cashback" is answered, then the answer goes out with the approval.
    const approveOnly = screen.getByRole("button", { name: "Approve only" });
    expect(approveOnly).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Yes"));
    await waitFor(() => expect(approveOnly).toBeEnabled());
  });

  it("disables both decisions during a rejection request and submits once", async () => {
    mocks.rejectOffer.mockReturnValue(new Promise(() => {}));
    renderPending();
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    fireEvent.change(screen.getByLabelText("Rejection reason"), {
      target: { value: "Not suitable" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject brand" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Rejecting…" })).toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: "Approve only" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(mocks.rejectOffer).toHaveBeenCalledTimes(1);
    expect(mocks.approveOffer).not.toHaveBeenCalled();
  });
});

/**
 * #2263 — the queue the operator is pushed back to must not still list the
 * offer they just approved.
 *
 * Sending them to the filtered list makes a stale cache self-contradictory in a
 * way the unfiltered list did not: the bell refetches and drops the item while
 * an "Awaiting review" table still shows it. `["offers","pending_review"]` is
 * not a prefix of the Brands list key `["offers","list",...]`, and the app-wide
 * default is `refetchOnMount: false`, so the list must be refetched here rather
 * than merely marked stale.
 */
describe("PendingOfferReviewRouteClient cache invalidation", () => {
  beforeEach(() => {
    cleanup();
    mocks.push.mockReset();
    mocks.lastPageProps = null;
    mocks.countrySet = "all";
    mocks.apiRole = "approver";
    mocks.brandsManage = true;
    mocks.approveOffer.mockReset().mockResolvedValue({ ok: true });
    mocks.rejectOffer.mockReset().mockResolvedValue({ ok: true });
    mocks.getOffers.mockReset().mockResolvedValue({
      data: [
        {
          _id: "o1",
          offer_id: 1,
          offer_name: "Merchant One",
          offer_name_display: "Merchant One",
          status: "pending_review",
          countries: "Thailand",
          cashback_allowed: true,
        },
      ],
      total: 1,
    });
  });

  it("refetches the Brands list after approving, not just the pending queue", async () => {
    const spy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    mocks.lastPageProps!.onApprove(mocks.lastPageProps!.offer);

    await waitFor(() =>
      expect(mocks.approveOffer).toHaveBeenCalledWith("o1", true),
    );
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: ["offers", "list"],
          // Inactive at this moment — the operator is on the review screen —
          // and `refetchOnMount: false` means arriving will not refetch it.
          refetchType: "all",
        }),
      ),
    );
    spy.mockRestore();
  });
});

/**
 * #2890: approve and reject need approver, or a custom role with brands:manage.
 * The page hides both decisions from anyone else, and the route does not send
 * them, so a stale tab cannot still approve or open the rejection form.
 */
describe("PendingOfferReviewRouteClient role gate (#2890)", () => {
  beforeEach(() => {
    cleanup();
    mocks.push.mockReset();
    mocks.lastPageProps = null;
    mocks.countrySet = "all";
    mocks.apiRole = "approver";
    mocks.brandsManage = true;
    mocks.approveOffer.mockReset().mockResolvedValue({ ok: true });
    mocks.rejectOffer.mockReset().mockResolvedValue({ ok: true });
    mocks.getOffers.mockReset().mockResolvedValue({
      data: [
        {
          _id: "o1",
          offer_id: 1,
          offer_name: "Merchant One",
          offer_name_display: "Merchant One",
          status: "pending_review",
          countries: "Thailand",
          cashback_allowed: true,
        },
      ],
      total: 1,
    });
  });

  afterEach(() => cleanup());

  function offered(name: string) {
    return screen.queryByRole("button", { name }) !== null;
  }

  it.each([
    ["support", true, false],
    ["viewer", true, false],
    [undefined, true, false],
    ["approver", true, true],
    ["superadmin", true, true],
    ["ops_lead", true, true],
    ["ops_lead", false, false],
  ] as Array<[string | undefined, boolean, boolean]>)(
    "given apiRole %s with brands:manage %s > then the decisions shown: %s",
    async (apiRole, brandsManage, shown) => {
      mocks.apiRole = apiRole;
      mocks.brandsManage = brandsManage;
      renderPending("o1");

      await screen.findByTestId("pending-review-page");
      expect(mocks.lastPageProps?.canDecide).toBe(shown);
      expect(offered("Approve only")).toBe(shown);
      expect(offered("Reject")).toBe(shown);
    },
  );

  it("given support > then Approve only does not reach the API", async () => {
    mocks.apiRole = "support";
    renderPending("o1");
    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());

    act(() => mocks.lastPageProps!.onApprove(mocks.lastPageProps!.offer));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mocks.approveOffer).not.toHaveBeenCalled();
  });

  it("given support > then Reject does not open the rejection reason", async () => {
    mocks.apiRole = "support";
    renderPending("o1");
    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());

    act(() => mocks.lastPageProps!.onReject(mocks.lastPageProps!.offer));
    expect(screen.queryByLabelText("Rejection reason")).toBeNull();
  });
});
