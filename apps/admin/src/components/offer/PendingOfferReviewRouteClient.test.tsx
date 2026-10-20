// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOffers: vi.fn(),
  approveOffer: vi.fn(),
  rejectOffer: vi.fn(),
  countrySet: "all" as "all" | readonly string[],
  push: vi.fn(),
  lastPageProps: null as {
    onClose: () => void;
    onApprove: (offer: { _id: string }) => void;
    onReject: (offer: { _id: string; offer_name?: string }) => void;
    cashbackAllowed?: boolean | null;
    onCashbackAllowedChange?: (next: boolean) => void;
  } | null,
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
    can: () => true,
    isHq: mocks.countrySet === "all",
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: () => null,
}));

vi.mock("./PendingOfferReviewContent", () => ({
  PendingOfferReviewPage: (props: {
    onClose: () => void;
    onApprove: (offer: { _id: string }) => void;
    onReject: (offer: { _id: string; offer_name?: string }) => void;
    cashbackAllowed?: boolean | null;
    onCashbackAllowedChange?: (next: boolean) => void;
  }) => {
    mocks.lastPageProps = props;
    return <div data-testid="pending-review-page" />;
  },
}));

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
    mocks.lastPageProps!.onApprove({ _id: "o1" });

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
    act(() => mocks.lastPageProps!.onApprove({ _id: "o1" }));

    await waitFor(() =>
      expect(mocks.approveOffer).toHaveBeenCalledWith("o1", false),
    );
  });

  it("does not approve while the cashback question is unanswered", async () => {
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    expect(mocks.lastPageProps!.cashbackAllowed).toBeNull();
    act(() => mocks.lastPageProps!.onApprove({ _id: "o1" }));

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
    // happy-dom ships no window.confirm, so there is nothing to spy on.
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    renderPending("o1");

    await waitFor(() => expect(mocks.lastPageProps).not.toBeNull());
    mocks.lastPageProps!.onReject({ _id: "o1", offer_name: "Merchant One" });

    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith("/brands?status=pending_review"),
    );
    vi.unstubAllGlobals();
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
    mocks.lastPageProps!.onApprove({ _id: "o1" });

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
