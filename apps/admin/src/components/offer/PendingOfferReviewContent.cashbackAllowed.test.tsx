// @vitest-environment happy-dom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PendingOfferRow } from "@/types/pendingOffer";
import { PendingOfferReviewPage } from "./PendingOfferReviewContent";

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

function pending(cashbackAllowed?: boolean | null): PendingOfferRow {
  return {
    _id: "o1",
    offer_id: 1,
    offer_name: "Merchant One",
    offer_name_display: "Merchant One",
    status: "pending_review",
    countries: "Thailand",
    ...(cashbackAllowed === undefined
      ? {}
      : { cashback_allowed: cashbackAllowed }),
  } as PendingOfferRow;
}

function Review({
  offer,
  onApprove,
}: {
  offer: PendingOfferRow;
  onApprove: (o: PendingOfferRow) => void;
}) {
  const [answer, setAnswer] = useState<boolean | null>(
    typeof offer.cashback_allowed === "boolean" ? offer.cashback_allowed : null,
  );
  return (
    <PendingOfferReviewPage
      offer={offer}
      onClose={vi.fn()}
      onApprove={onApprove}
      onReject={vi.fn()}
      cashbackAllowed={answer}
      onCashbackAllowedChange={setAnswer}
    />
  );
}

const REASON = "Answer “Partner allows cashback” before approving.";

// #3112: "Partner allows cashback" has no default. Nothing is pre-selected,
// and Approve stays off, with the reason, until the reviewer answers. The
// button reads "Approve only" since #2885 (approval does not publish).
describe("PendingOfferReviewPage partner allows cashback", () => {
  afterEach(() => cleanup());

  it.each([
    ["a new partner programme (null)", null],
    ["a row from before the question (missing)", undefined],
  ])(
    "given %s > then nothing is selected and Approve is off with the reason",
    (_label, value) => {
      const onApprove = vi.fn();
      render(<Review offer={pending(value)} onApprove={onApprove} />);

      const group = screen.getByRole("group", {
        name: "Partner allows cashback",
      });
      expect(group).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Yes" })).not.toBeChecked();
      expect(screen.getByRole("radio", { name: "No" })).not.toBeChecked();
      const approve = screen.getByRole("button", { name: "Approve only" });
      expect(approve).toBeDisabled();
      expect(screen.getByText(REASON)).toBeInTheDocument();
      fireEvent.click(approve);
      expect(onApprove).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["Yes", true],
    ["No", false],
  ])(
    "given the reviewer picks %s > then Approve turns on and the reason goes",
    (label) => {
      const onApprove = vi.fn();
      render(<Review offer={pending(null)} onApprove={onApprove} />);

      fireEvent.click(screen.getByRole("radio", { name: label }));

      expect(screen.getByRole("radio", { name: label })).toBeChecked();
      expect(screen.queryByText(REASON)).toBeNull();
      const approve = screen.getByRole("button", { name: "Approve only" });
      expect(approve).toBeEnabled();
      fireEvent.click(approve);
      expect(onApprove).toHaveBeenCalledTimes(1);
    },
  );

  it("given a row already answered No > then No shows selected and Approve is on", () => {
    render(<Review offer={pending(false)} onApprove={vi.fn()} />);

    expect(screen.getByRole("radio", { name: "No" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Yes" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Approve only" })).toBeEnabled();
  });

  // #3112 review M1: approve cannot change a stored answer (the API answers
  // 409), so the review page shows it read only and says where to change it.
  it.each([
    ["Yes", true],
    ["No", false],
  ])(
    "given a row already answered %s > then the choice is read only and points to the brand page",
    (label, value) => {
      const onApprove = vi.fn();
      render(<Review offer={pending(value)} onApprove={onApprove} />);

      expect(screen.getByRole("radio", { name: label })).toBeChecked();
      expect(screen.getByRole("radio", { name: "Yes" })).toBeDisabled();
      expect(screen.getByRole("radio", { name: "No" })).toBeDisabled();
      expect(
        screen.getByText(
          "Already answered. Change “Partner allows cashback” on the brand page.",
        ),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Approve only" }));
      expect(onApprove).toHaveBeenCalledTimes(1);
    },
  );
});
