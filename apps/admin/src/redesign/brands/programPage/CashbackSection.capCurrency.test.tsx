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
 * #4365, review round 3, finding M2: the payout compares a Max cap with the
 * purchase as it is paid out. A THB purchase stays THB; a purchase in any
 * other currency is converted to USD when it comes in. So both caps on a
 * program are in THB on a THB (or blank) program and in USD on any other,
 * never in the raw program currency: a cap typed as 100000 "VND" pays out as
 * a 100,000 USD cap. The section labels both caps in that currency, and the
 * upsize save sends it with the cap, so the API checks the currency the admin
 * was shown (`checkAdminV2UpsizeMaxCapCurrency`).
 */

function offer(overrides: Partial<Record<keyof Offer, unknown>> = {}): Offer {
  return {
    _id: "66f1c2a9e4b07d3a1c5e8f99",
    offer_id: 9001,
    offer_name: "Shopee VN - CPS",
    offer_name_display: "Shopee VN",
    tracking_link: "https://invl.me/cl000099",
    lookup_value: "shopee_vn",
    countries: "Vietnam",
    countries_iso: ["VN"],
    currency: "VND",
    categories: "Marketplace",
    commissions: [{ Commission: "10%" }],
    disabled: false,
    status: "approved",
    commission_store: 7,
    max_cap: 25,
    all_product_types: true,
    product_types: [],
    competitor_rates: [],
    cashback_allowed: true,
    brand_id: "brand-9",
    source: "involve",
    upsize_start_date: "2026-11-10",
    upsize_end_date: "2026-11-20",
    upsize_start_time: "00:00",
    upsize_end_time: "23:59",
    upsize_all_product_types: true,
    upsize_special_commission: 10,
    upsize_max_cap: null,
    logo: "",
    logo_desktop: "",
    ...overrides,
  } as unknown as Offer;
}

function renderSection(
  program: Offer,
  open: { cashback?: boolean; upsize?: boolean } = {},
) {
  const onSaved = vi.fn();
  render(
    <CashbackSection
      offer={program}
      feePercent={30}
      feeIsFallback={false}
      feePending={false}
      edit={{
        canEdit: true,
        open: open.cashback ?? false,
        blocked: false,
        onEdit: vi.fn(),
        onClose: vi.fn(),
        onSaved,
      }}
      upsizeOpen={open.upsize ?? false}
      onEditUpsize={vi.fn()}
    />,
  );
  return { onSaved };
}

/** The multipart body of the one PATCH the save sent. */
async function savedBody(): Promise<FormData> {
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
  // #6498: the upsize saves through the upsize-only save.
  expect(mocks.patch.mock.calls[0]?.[0]).toBe(
    "/admin/offer/66f1c2a9e4b07d3a1c5e8f99/upsize",
  );
  return mocks.patch.mock.calls[0]?.[1] as FormData;
}

describe("CashbackSection > the Max cap currency is the one the payout counts the cap in (#4365)", () => {
  beforeEach(() => {
    // #6498: the sample upsize runs 10–20 Nov 2026, so "today" is pinned
    // inside it; past the end its draft would open with no dates.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 15, 10, 0));
    mocks.fetcher.mockReset();
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([
    ["VND", "USD"],
    ["PHP", "USD"],
    ["USD", "USD"],
    ["THB", "THB"],
    ["", "THB"],
  ])(
    "given a program in %j > then the upsize Max cap reads in %s and the save sends that currency with the cap",
    async (programCurrency, capCurrency) => {
      const { onSaved } = renderSection(offer({ currency: programCurrency }), {
        upsize: true,
      });
      const field = screen.getByLabelText(/Max cap/);
      expect(field).toHaveAccessibleDescription(
        `In ${capCurrency}, the currency this program's purchases are paid out in.`,
      );

      await userEvent.clear(field);
      await userEvent.type(field, "100000");
      await userEvent.click(
        screen.getByRole("button", { name: "Save changes" }),
      );

      const body = await savedBody();
      expect(body.get("upsize_max_cap")).toBe("100000");
      expect(body.getAll("upsize_max_cap_currency")).toEqual([capCurrency]);
      await waitFor(() =>
        expect(onSaved).toHaveBeenCalledWith("Upsize event saved."),
      );
    },
  );

  it("given an upsize event with no Max cap > then the save clears the cap and sends no currency", async () => {
    renderSection(offer({ upsize_max_cap: 500 }), { upsize: true });
    const field = screen.getByLabelText(/Max cap/);
    expect(field).toHaveValue("500");

    await userEvent.clear(field);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const body = await savedBody();
    expect(body.get("upsize_max_cap")).toBe("");
    expect(body.has("upsize_max_cap_currency")).toBe(false);
  });

  it("given the upsize event switched Off > then the save removes the cap and sends no currency", async () => {
    renderSection(offer({ upsize_max_cap: 500 }), { upsize: true });

    await userEvent.selectOptions(screen.getByLabelText("Upsize event"), "off");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const body = await savedBody();
    expect(body.get("upsize_max_cap")).toBe("");
    expect(body.has("upsize_max_cap_currency")).toBe(false);
  });

  it("given a VND program with a Max cap of 25 > then the page shows it in USD, never VND", () => {
    renderSection(offer());

    const term = screen.getByText("Max cap", { selector: "dt" });
    const value = term.parentElement?.querySelector("dd");
    expect(value).toHaveTextContent("25.00 USD");
    expect(document.body).not.toHaveTextContent(/VND/);
  });

  it("given a VND program > then the Cashback editor labels the Max cap in USD", () => {
    renderSection(offer(), { cashback: true });

    expect(screen.getByLabelText("Max cap")).toHaveAccessibleDescription(
      "Per purchase, after the fee, in USD. An empty box keeps the saved cap.",
    );
  });

  it("given a THB program > then the Cashback editor keeps THB", () => {
    renderSection(offer({ currency: "THB" }), { cashback: true });

    expect(screen.getByLabelText("Max cap")).toHaveAccessibleDescription(
      "Per purchase, after the fee, in THB. An empty box keeps the saved cap.",
    );
  });
});
