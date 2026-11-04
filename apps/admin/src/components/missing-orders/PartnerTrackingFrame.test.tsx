// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  MissingOrderClaim,
  MissingOrderPartnerTracking,
} from "@gogocash/contracts";

import PartnerTrackingFrame from "./PartnerTrackingFrame";

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

const claim: MissingOrderClaim = {
  id: "claim-1",
  userId: "user-1",
  userName: "Claim Seeker",
  email: null,
  phone: null,
  merchantId: "offer-1",
  merchantName: "Shopee",
  offerSource: "involve",
  providerOfferId: 5031,
  orderId: "ORDER-9",
  orderAmount: 100,
  currency: "THB",
  purchaseDate: "2026-07-01T00:00:00.000Z",
  expectedCashback: null,
  overrideCashback: null,
  submittedDate: "2026-07-02T00:00:00.000Z",
  remarks: "",
  status: "pending",
  assignedTo: null,
  evidence: [],
  notes: [],
  resolutionNote: null,
  rejectionReason: null,
  resolvedAt: null,
  schemaVersion: 2,
};

// No tap, so partner and programme come from the programme the customer picked.
const noTap: MissingOrderPartnerTracking = {
  found: false,
  partnerFrom: "customer_pick",
  partner: "Involve Asia",
  partnerSource: "involve",
  programme: "Shopee TH - CPS",
  providerOfferId: 5031,
  lastTapAt: null,
  tapCount: 0,
  programmeTaps: [],
};

// Neither a tap nor a picked programme — nothing names the partner.
const nothingKnown: MissingOrderPartnerTracking = {
  ...noTap,
  partnerFrom: null,
  partner: null,
  partnerSource: null,
  programme: null,
  providerOfferId: null,
};

const failed = {
  failedTapCount: 2,
  lastFailedTapAt: "2026-06-30T14:40:00.000Z",
  failureCodes: ["OFFER_NOT_AVAILABLE"],
};

function renderFrame(partnerTracking: MissingOrderPartnerTracking) {
  render(<PartnerTrackingFrame claim={{ ...claim, partnerTracking }} />);
  return screen.getByRole("region", { name: "Partner tracking" });
}

afterEach(cleanup);

// #3096 — a customer whose Shop Now failed is not a customer who never tapped.
describe("PartnerTrackingFrame failed taps", () => {
  it("given only failed taps and no picked programme > says the link failed instead of no tracking", () => {
    const frame = renderFrame({ ...nothingKnown, ...failed });

    expect(frame).toHaveTextContent(
      "The customer tapped Shop Now but the link failed",
    );
    expect(frame).toHaveTextContent("Failed Shopee taps");
    expect(frame).toHaveTextContent("2 failed taps · last");
    expect(frame).toHaveTextContent(
      "2 failed Shopee taps in the programme's tracking window before this purchase (Offer not available). No tracking link was made",
    );
    expect(frame).not.toHaveTextContent("No Shopee tracking found");
    expect(frame).not.toHaveTextContent("will most likely reject");
  });

  it("given a lower-bound failed-tap count > says at least that many in the row and the notice", () => {
    const frame = renderFrame({
      ...nothingKnown,
      ...failed,
      failedTapCountCapped: true,
    });

    expect(frame).toHaveTextContent("2+ failed taps · last");
    expect(frame).toHaveTextContent(
      "At least this many: some older failed taps may not be counted",
    );
    expect(frame).toHaveTextContent(
      "2+ failed Shopee taps in the programme's tracking window before this purchase",
    );
  });

  it("given an exact failed-tap count > shows no lower-bound note", () => {
    const frame = renderFrame({ ...nothingKnown, ...failed });

    expect(frame).not.toHaveTextContent("2+");
    expect(frame).not.toHaveTextContent("At least this many");
  });

  it("given failed taps and the customer's pick > warns about the failed link and still offers the pack to send", () => {
    const frame = renderFrame({ ...noTap, ...failed });

    expect(frame).toHaveTextContent(
      "The customer tapped Shop Now but the link failed",
    );
    expect(frame).toHaveTextContent(
      "For Involve Asia · Missing Conversion Tool",
    );
  });

  it("given no failed taps > keeps the no-tracking notice and shows 0 failed taps", () => {
    const frame = renderFrame({
      ...nothingKnown,
      failedTapCount: 0,
      lastFailedTapAt: null,
      failureCodes: [],
    });

    expect(frame).toHaveTextContent("No Shopee tracking found");
    expect(frame).toHaveTextContent("Failed Shopee taps0");
    expect(frame).not.toHaveTextContent("link failed");
  });

  it("given a lower bound of zero > treats it as not known: no failed-taps row and the no-tracking notice", () => {
    const frame = renderFrame({
      ...nothingKnown,
      failedTapCount: 0,
      failedTapCountCapped: true,
      lastFailedTapAt: null,
      failureCodes: [],
    });

    expect(frame).toHaveTextContent("No Shopee tracking found");
    expect(frame).not.toHaveTextContent("Failed Shopee taps");
    expect(frame).not.toHaveTextContent("link failed");
  });

  it("given an API that does not send failed taps > renders exactly as before, with no failed-taps row", () => {
    const frame = renderFrame(nothingKnown);

    expect(frame).toHaveTextContent("No Shopee tracking found");
    expect(frame).not.toHaveTextContent("Failed Shopee taps");
  });

  it("given a real tap and a failed tap > keeps the traced view and only adds the failed-taps row", () => {
    const frame = renderFrame({
      ...noTap,
      found: true,
      partnerFrom: "last_tap",
      lastTapAt: "2026-07-01T07:03:00.000Z",
      tapCount: 1,
      ...failed,
    });

    expect(frame).toHaveTextContent("Failed Shopee taps");
    expect(frame).not.toHaveTextContent("link failed");
    expect(frame).not.toHaveTextContent("no tracking found");
  });
});

describe("PartnerTrackingFrame proof of purchase", () => {
  it("given a bare legacy Drive id and a stored-media ref > shows the Drive thumbnail and streams the stored one", () => {
    render(
      <PartnerTrackingFrame
        claim={{
          ...claim,
          evidence: [
            "1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh",
            "https://media.gogocash.co/missing-orders/abc/slip.webp",
          ],
        }}
      />,
    );
    const frame = screen.getByRole("region", { name: "Partner tracking" });

    expect(
      Array.from(frame.querySelectorAll("img")).map((img) =>
        img.getAttribute("src"),
      ),
    ).toEqual([
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
      "/api/backend/admin/stored-media/stream?ref=https%3A%2F%2Fmedia.gogocash.co%2Fmissing-orders%2Fabc%2Fslip.webp",
    ]);
  });
});
