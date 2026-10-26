// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CASHBACK_ALLOWED_APPROVE_REASON } from "@/lib/cashbackAllowed";
import type { PendingOfferRow } from "@/types/pendingOffer";
import { PendingOfferReviewPage } from "./PendingOfferReviewContent";

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

const NOTICE_DECIDE =
  "Only an Approver or Super Admin can approve or reject new brands.";

const offer = {
  _id: "o1",
  offer_id: 1,
  offer_name: "Merchant One",
  offer_name_display: "Merchant One",
  status: "pending_review",
  countries: "Thailand",
  cashback_allowed: null,
} as PendingOfferRow;

function renderPage(canDecide?: boolean) {
  render(
    <PendingOfferReviewPage
      offer={offer}
      onClose={vi.fn()}
      onApprove={vi.fn()}
      onReject={vi.fn()}
      cashbackAllowed={null}
      onCashbackAllowedChange={vi.fn()}
      canDecide={canDecide}
    />,
  );
}

// #2890: approve and reject need approver, or a custom role with brands:manage.
describe("PendingOfferReviewPage role gate (#2890)", () => {
  beforeEach(() => cleanup());
  afterEach(() => cleanup());

  it("given canDecide false > then neither decision is offered, the answer is read only, and no reason is asked", () => {
    renderPage(false);

    expect(screen.queryByRole("button", { name: "Approve only" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.getByText(NOTICE_DECIDE)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Yes" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "No" })).toBeDisabled();
    expect(screen.queryByText(CASHBACK_ALLOWED_APPROVE_REASON)).toBeNull();
  });

  it("given canDecide omitted > then both decisions are offered, the answer can be picked, and no notice shows", () => {
    renderPage();

    expect(
      screen.getByRole("button", { name: "Approve only" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reject" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Yes" })).toBeEnabled();
    expect(screen.getByRole("radio", { name: "No" })).toBeEnabled();
    expect(screen.queryByText(NOTICE_DECIDE)).toBeNull();
  });
});
