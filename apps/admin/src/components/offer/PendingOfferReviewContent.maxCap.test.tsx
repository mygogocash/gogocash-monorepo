// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PendingOfferRow } from "@/types/pendingOffer";
import { PendingOfferReviewPage } from "./PendingOfferReviewContent";

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

function renderReview(fields: Partial<PendingOfferRow>) {
  const offer = {
    _id: "o1",
    offer_id: 1,
    offer_name: "Merchant One",
    offer_name_display: "Merchant One",
    status: "pending_review",
    countries: "Thailand",
    ...fields,
  } as PendingOfferRow;
  render(
    <PendingOfferReviewPage
      offer={offer}
      onClose={vi.fn()}
      onApprove={vi.fn()}
      onReject={vi.fn()}
    />,
  );
}

describe("PendingOfferReviewPage > Max cap (admin) (#2837)", () => {
  afterEach(() => cleanup());

  it("given a new offer with Max cap 0 > then it reads None, not a cap of 0", () => {
    renderReview({ max_cap: 0, currency: "THB" } as Partial<PendingOfferRow>);

    expect(screen.getByText("None")).toBeInTheDocument();
  });

  it("given a cap on an offer paying in MYR > then it reads in USD, the money the cap is applied in", () => {
    renderReview({ max_cap: 100, currency: "MYR" } as Partial<PendingOfferRow>);

    expect(screen.getByText("100 USD")).toBeInTheDocument();
  });
});
