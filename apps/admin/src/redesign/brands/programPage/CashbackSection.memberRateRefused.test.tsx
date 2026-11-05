// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  patch: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: mocks.fetcher,
}));

import CashbackSection from "./CashbackSection";

/*
 * #4939 AC 10, #5176 (review L4 of #5142): at MEMBER_RATE_CEILING_REFUSE_ENABLED
 * `1` the API refuses a save that raises a member rate above the partner limit
 * with 409 MEMBER_RATE_ABOVE_PARTNER. The admin shows the API's message, which
 * carries the numbers; it never works the limit out itself.
 */
const REFUSED =
  "Cashback 4.9% is above what the partner pays after our 30% fee. Set it to at most 2.94%.";

/** The axios client rejects with the response (`client.ts` interceptor). */
const refusal = {
  status: 409,
  data: {
    statusCode: 409,
    code: "MEMBER_RATE_ABOVE_PARTNER",
    message: REFUSED,
  },
};

function offer(): Offer {
  return {
    _id: "66f1c2a9e4b07d3a1c5e8f20",
    offer_id: 4883,
    offer_name: "Agoda - CPS",
    offer_name_display: "Agoda",
    tracking_link: "https://invl.me/cl000002",
    lookup_value: "agoda_th",
    countries: "Thailand",
    countries_iso: ["TH"],
    currency: "THB",
    categories: "Travel",
    commissions: [{ Commission: "4.2%" }],
    disabled: false,
    status: "approved",
    commission_store: 2.94,
    max_cap: null,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: "involve",
    logo: "",
    logo_desktop: "",
  } as unknown as Offer;
}

describe("CashbackSection > a save the API refuses above the partner limit (#4939, #5176)", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset();
    mocks.patch.mockReset().mockRejectedValue(refusal);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("given Cashback raised to 4.9 on a 4.2% partner rate and a 409 MEMBER_RATE_ABOVE_PARTNER > then the API's message is shown and the section stays open", async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(
      <CashbackSection
        offer={offer()}
        feePercent={30}
        feeIsFallback={false}
        feePending={false}
        edit={{
          canEdit: true,
          open: true,
          blocked: false,
          onEdit: vi.fn(),
          onClose,
          onSaved,
        }}
        upsizeOpen={false}
        onEditUpsize={vi.fn()}
      />,
    );

    await userEvent.selectOptions(
      screen.getByLabelText("GoGoCash fee"),
      "manual",
    );
    const membersGet = screen.getByLabelText("Members get");
    await userEvent.clear(membersGet);
    await userEvent.type(membersGet, "4.9");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(REFUSED);
    const body = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(mocks.patch.mock.calls[0]?.[0]).toBe(
      "/admin/update-offer/66f1c2a9e4b07d3a1c5e8f20",
    );
    expect(body.get("commission_store")).toBe("4.9");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save changes" }),
      ).toBeEnabled(),
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Members get")).toHaveValue("4.9");
  });
});
