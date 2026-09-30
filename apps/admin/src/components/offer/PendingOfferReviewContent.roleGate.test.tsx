// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PendingOfferRow } from "@/types/pendingOffer";
import { PendingOfferReviewPage } from "./PendingOfferReviewContent";

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

const offer = {
  _id: "o1",
  offer_id: 1,
  offer_name: "Merchant One",
  offer_name_display: "Merchant One",
  status: "pending_review",
  countries: "Thailand",
} as PendingOfferRow;

function renderReview(canDecide?: boolean) {
  render(
    <PendingOfferReviewPage
      offer={offer}
      onClose={vi.fn()}
      onApprove={vi.fn()}
      onReject={vi.fn()}
      canDecide={canDecide}
    />,
  );
}

// POST /admin/offer/:id/approve and /reject need approver, or a custom role
// with brands:manage (#2890 role check).
describe("PendingOfferReviewPage role gate", () => {
  afterEach(() => cleanup());

  it("given canDecide false > then Approve and Reject are hidden and the reason is shown", () => {
    renderReview(false);

    expect(screen.queryByRole("button", { name: "Approve only" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(
      screen.getByText(
        "Only an Approver or Super Admin can approve or reject new brands.",
      ),
    ).toBeInTheDocument();
  });

  it("given canDecide omitted > then Approve and Reject stay", () => {
    renderReview();

    expect(
      screen.getByRole("button", { name: "Approve only" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reject" })).toBeInTheDocument();
  });
});
