// @vitest-environment happy-dom
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PendingOfferRow } from "@/types/pendingOffer";
import { PendingOfferReviewPage } from "./PendingOfferReviewContent";

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

/**
 * #2849: the pending brand review's "Max cap (admin)" row says Off for an Off
 * cap (0, below 0, none or unreadable). Any other cap prints cut to 2 decimals
 * in the currency the cap is checked in. The harness is the cashback-allowed
 * test's.
 */
function pending(overrides: Partial<PendingOfferRow>): PendingOfferRow {
  return {
    _id: "o1",
    offer_id: 1,
    offer_name: "Merchant One",
    offer_name_display: "Merchant One",
    status: "pending_review",
    countries: "Thailand",
    currency: "THB",
    ...overrides,
  } as PendingOfferRow;
}

function renderWithCap(overrides: Partial<PendingOfferRow>) {
  render(
    <PendingOfferReviewPage
      offer={pending(overrides)}
      onClose={vi.fn()}
      onApprove={vi.fn()}
      onReject={vi.fn()}
    />,
  );
}

/** The value beside the "Max cap (admin)" label in the admin section. */
function maxCapValue(): string | null | undefined {
  const section = document.getElementById("pending-offer-section-admin");
  const label = within(section as HTMLElement).getByText("Max cap (admin)");
  return label.nextElementSibling?.textContent;
}

describe("PendingOfferReviewPage Max cap (#2849)", () => {
  afterEach(() => cleanup());

  it("given Max cap 0 > then the row says Off, not 0", () => {
    renderWithCap({ max_cap: 0 });

    expect(maxCapValue()).toBe("Off");
  });

  it("given no Max cap > then the row says Off, not a dash", () => {
    renderWithCap({ max_cap: null });

    expect(maxCapValue()).toBe("Off");
  });

  it("given Max cap 12.5 on a THB shop > then the row says 12.50 THB", () => {
    renderWithCap({ max_cap: 12.5, currency: "THB" });

    expect(maxCapValue()).toBe("12.50 THB");
  });
});
