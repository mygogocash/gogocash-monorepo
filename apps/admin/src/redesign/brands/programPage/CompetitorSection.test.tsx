// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

const mocks = vi.hoisted(() => ({ patch: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch, get: vi.fn() },
  fetcher: vi.fn(),
}));

import CompetitorSection from "./CompetitorSection";

/*
 * #5525, item 6 (#5512 review round 3, Low 3): the Competitor rate save
 * built a second Cashback body from the stored rates, one the Auto limit
 * (`cashbackSave`) never saw, so a stale read wrote old member rates back
 * unchecked. It now sends `competitor_rates` alone: the API keeps every field
 * a save does not send (admin.service.ts, `updateOfferLegacy` and
 * `updateOfferWithIntegrity`), so this save writes no member rate.
 */

const OFFER_ID = "66f1c2a9e4b07d3a1c5e8f20";

/** An Auto program whose stored rates are above its 2.8 limit. */
function program(): Offer {
  return {
    _id: OFFER_ID,
    offer_id: 4883,
    offer_name: "Agoda - CPS",
    offer_name_display: "Agoda",
    tracking_link: "https://invl.me/cl000002",
    lookup_value: "agoda_th",
    countries: "Thailand",
    countries_iso: ["TH"],
    currency: "THB",
    categories: "Travel",
    commissions: [{ Commission: "4%" }],
    disabled: false,
    status: "approved",
    fee_mode: "auto",
    commission_store: 3,
    max_cap: 500,
    all_product_types: false,
    product_types: [
      {
        name: "Hotels",
        pay_in: "cashback",
        commission_info: "3",
        description: "",
      },
    ],
    competitor_rates: [
      {
        platform: "magpie",
        net_rate_percent: 2,
        as_of: "2026-10-01",
        caveat: "none",
      },
      {
        platform: "shopback",
        net_rate_percent: 4,
        as_of: "2026-10-01",
        caveat: "none",
      },
    ],
    cashback_allowed: true,
    brand_id: "brand-1",
    source: "involve",
    logo: "",
    logo_desktop: "",
  } as unknown as Offer;
}

function renderSection() {
  const onSaved = vi.fn();
  render(
    <CompetitorSection
      offer={program()}
      edit={{
        canEdit: true,
        open: true,
        blocked: false,
        onEdit: vi.fn(),
        onClose: vi.fn(),
        onSaved,
      }}
    />,
  );
  return { onSaved };
}

async function savedBody(): Promise<FormData> {
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
  expect(mocks.patch.mock.calls[0]?.[0]).toBe(
    `/admin/update-offer/${OFFER_ID}`,
  );
  return mocks.patch.mock.calls[0]?.[1] as FormData;
}

describe("CompetitorSection > the save sends the competitor rates alone (#5525)", () => {
  beforeEach(() => {
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("given a ShopBack rate saved on an Auto program with rates above its limit > then only competitor_rates is sent, with the other platforms kept", async () => {
    const { onSaved } = renderSection();
    const rate = screen.getByLabelText("ShopBack rate");

    await userEvent.clear(rate);
    await userEvent.type(rate, "5.5");
    const asOf = screen.getByLabelText("As of");
    await userEvent.clear(asOf);
    await userEvent.type(asOf, "01/11/2026");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const body = await savedBody();
    expect([...body.keys()]).toEqual(["competitor_rates"]);
    expect(JSON.parse(String(body.get("competitor_rates")))).toEqual([
      {
        platform: "magpie",
        net_rate_percent: 2,
        as_of: "2026-10-01",
        caveat: "none",
      },
      {
        platform: "shopback",
        net_rate_percent: 5.5,
        as_of: "2026-11-01",
        caveat: "none",
      },
    ]);
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith("Competitor rate saved."),
    );
  });

  it("given the ShopBack rate cleared > then only competitor_rates is sent, without ShopBack", async () => {
    const { onSaved } = renderSection();

    await userEvent.clear(screen.getByLabelText("ShopBack rate"));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const body = await savedBody();
    expect([...body.keys()]).toEqual(["competitor_rates"]);
    expect(JSON.parse(String(body.get("competitor_rates")))).toEqual([
      {
        platform: "magpie",
        net_rate_percent: 2,
        as_of: "2026-10-01",
        caveat: "none",
      },
    ]);
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith("Competitor rate cleared."),
    );
  });
});
