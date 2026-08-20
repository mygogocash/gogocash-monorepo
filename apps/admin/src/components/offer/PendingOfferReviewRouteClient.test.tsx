// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOffers: vi.fn(),
  countrySet: "all" as "all" | readonly string[],
  push: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getOffers: mocks.getOffers,
    approveOffer: vi.fn(),
    rejectOffer: vi.fn(),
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
  PendingOfferReviewPage: () => <div data-testid="pending-review-page" />,
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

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
