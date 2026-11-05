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

function offer(over: Partial<Offer> = {}): Offer {
  return {
    _id: "66f1c2a9e4b07d3a1c5e8f20",
    offer_id: 5031,
    offer_name: "Shopee TH - CPS",
    offer_name_display: "Shopee TH - CPS",
    tracking_link: "https://invl.me/cl000001",
    lookup_value: "shopee_th",
    countries: "Thailand",
    countries_iso: ["TH"],
    currency: "THB",
    categories: "Marketplace",
    commissions: [{ Commission: "21.43%" }],
    disabled: false,
    status: "approved",
    commission_store: 7,
    max_cap: null,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: "involve",
    deeplink_store_id: "shopee_cps",
    merchant_domains: ["shopee.co.th"],
    tracking_period_mode: "auto",
    tracking_mode: "auto",
    confirm_mode: "auto",
    flow_type: "three_step",
    validation_terms: 30,
    payment_terms: 45,
    tracking_period: {
      tracking_days: 30,
      confirm_days: 45,
      source: "partner",
      tracking_source: "partner",
      confirm_source: "partner",
      flow_type: "three_step",
    },
    logo: "",
    logo_desktop: "",
    ...over,
  } as Offer;
}

/** The program's Cashback section open for editing, one product type at a time. */
function renderCashback(feePercent: number) {
  return render(
    <CashbackSection
      offer={offer({ all_product_types: false, product_types: [] })}
      feePercent={feePercent}
      feeIsFallback={false}
      feePending={false}
      edit={{
        canEdit: true,
        open: true,
        blocked: false,
        onEdit: vi.fn(),
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }}
      upsizeOpen={false}
      onEditUpsize={vi.fn()}
    />,
  );
}

describe("CashbackSection > a cash product type asks for the member amount (#3129)", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset();
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("R1: given Pays in set to cash at a 30% fee > then the field asks for the member amount and says what to enter", async () => {
    renderCashback(30);
    await userEvent.selectOptions(screen.getByLabelText("Pays in"), "cash");

    const field = screen.getByLabelText("Member amount (after 30% fee)");
    expect(field).toBeInTheDocument();
    expect(field).toHaveAccessibleDescription(
      "Members see this amount exactly as typed. Enter what the member receives after the 30% fee, cut to 2 decimals (partner USD 9.10 → USD 6.37). In THB.",
    );
    expect(screen.queryByLabelText("Amount")).toBeNull();
  });

  it("R1b: given a 25% fee > then the field is labelled for 25% and its example cuts 6.825 to USD 6.82", async () => {
    renderCashback(25);
    await userEvent.selectOptions(screen.getByLabelText("Pays in"), "cash");

    const field = screen.getByLabelText("Member amount (after 25% fee)");
    expect(field).toBeInTheDocument();
    expect(field).toHaveAccessibleDescription(
      expect.stringContaining("USD 6.82"),
    );
  });

  it("R2: given a cash product type of 6.37 > then the row is saved as typed in THB, with no fee taken off", async () => {
    renderCashback(30);
    await userEvent.type(
      screen.getByLabelText("Product type name"),
      "1-month plan",
    );
    await userEvent.selectOptions(screen.getByLabelText("Pays in"), "cash");
    await userEvent.type(screen.getByLabelText(/amount/i), "6.37");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());

    const body = mocks.patch.mock.calls[0]?.[1] as FormData;
    const rows = JSON.parse(String(body.get("product_types")));
    expect(rows).toEqual([
      expect.objectContaining({
        name: "1-month plan",
        pay_in: "cash",
        commission_info: "",
        amount: 6.37,
        currency: "THB",
      }),
    ]);
  });
});
