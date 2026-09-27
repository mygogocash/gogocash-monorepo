// @vitest-environment happy-dom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer, OfferRequestForm } from "@/types/api";
import FormOffer from "./FormOffer";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  fetchOffers: vi.fn(),
  fee: { feePercent: 30, isFallback: true },
}));

vi.mock("@/lib/axios/client", () => ({
  default: {
    get: mocks.get,
    patch: mocks.patch,
    post: mocks.post,
  },
  fetcher: mocks.fetcher,
}));

vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => ({ ...mocks.fee }),
}));

vi.mock("@/hooks/useObjectUrl", () => ({
  useObjectUrl: () => null,
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: (props: { alt: string; src: string }) => (
    <span data-image-src={props.src}>{props.alt}</span>
  ),
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

function offer(id = "offer-1", categories = "Shopping"): Offer {
  return {
    _id: id,
    offer_id: 1,
    __v: 0,
    categories,
    commission_tracking: "",
    commissions: [],
    countries: "Thailand",
    currency: "THB",
    datetime_created: new Date("2026-01-01"),
    datetime_updated: new Date("2026-01-01"),
    description: "",
    directory_page: "",
    is_require_approval: 0,
    logo: "",
    lookup_value: id,
    marketplace_store_offer: false,
    merchant_id: 1,
    merchant_domains: ["merchant.example"],
    offer_name: `Offer ${id}`,
    payment_terms: 0,
    preview_url: "",
    special_commissions: [],
    tracking_link: "https://merchant.example/track",
    tracking_type: "",
    validation_terms: 30,
    logo_desktop: "",
    logo_mobile: "",
    banner: "",
    logo_circle: "",
    disabled: false,
    offer_name_display: `Offer ${id}`,
    commission_store: 7,
    max_cap: null,
    banner_mobile: "",
    extra_store: false,
  };
}

function form(id = "offer-1", commissionStore = 7): OfferRequestForm {
  return {
    logo_desktop: null,
    logo_mobile: null,
    banner: null,
    logo_circle: null,
    offer_name_display: `Offer ${id}`,
    lookup_value: id,
    disabled: false,
    max_cap: null,
    commission_store: commissionStore,
    competitor_rates: [],
    commission_entry_mode: "auto",
    id,
    banner_mobile: null,
    extra_store: false,
    upsize_start_date: null,
    upsize_end_date: null,
    upsize_start_time: null,
    upsize_end_time: null,
    upsize_special_commission: null,
    upsize_max_cap: null,
    upsize_all_product_types: true,
    upsize_product_types: [],
    product_types: [],
    all_product_types: true,
    admin_commission_info: [],
    policy_category_id: "",
    custom_terms: "",
    note_to_user: "",
    affiliate_network_id: "involve_asia",
    deeplink_store_id: "",
    offer_display_tags: {
      brand_category_enabled: false,
      brand_category_label: "",
      extra_cashback_tag: false,
      grab_coupon_tag: false,
      expire_in_days_enabled: false,
      expire_in_days: null,
    },
    tracking_period_mode: "auto",
    tracking_mode: "auto",
    confirm_mode: "auto",
    tracking_days: null,
    confirm_days: null,
    flow_type: "three_step",
    tracking_subtitle: null,
    confirm_subtitle: null,
  };
}

function renderCashback(
  overrides: Partial<Offer> & { max_cap?: number | null },
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const loaded = { ...offer(), ...overrides } as Offer;
  function Harness() {
    const [current, setCurrent] = useState<OfferRequestForm>({
      ...form(),
      max_cap: (overrides.max_cap ?? null) as number | null,
    });
    return (
      <FormOffer
        fetchOffers={mocks.fetchOffers}
        openModal={loaded}
        setOpenModal={vi.fn()}
        form={current}
        setForm={setCurrent}
        isLoading={false}
        setIsLoading={vi.fn()}
        pageLayout
      />
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
}

const cashback = () =>
  within(document.getElementById("offer-section-cashback") as HTMLElement);

const lastPatchBody = () =>
  mocks.patch.mock.calls.at(-1)?.[1] as FormData | undefined;

describe("FormOffer > Max cap switch (#2837)", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => cleanup());

  it("given a shop at Max cap 0 today > then the card reads None, because 0 means Off", () => {
    renderCashback({ max_cap: 0 });

    expect(cashback().getByText("None")).toBeInTheDocument();
  });

  it("given a cap of 50 on a shop that pays in THB > then the card reads 50 THB", () => {
    renderCashback({ max_cap: 50, currency: "THB" });

    expect(cashback().getByText("50 THB")).toBeInTheDocument();
  });

  it("given a cap on a shop that pays in another currency > then it reads in USD, the money that purchase is paid in", () => {
    renderCashback({ max_cap: 5, currency: "SGD" });

    expect(cashback().getByText("5 USD")).toBeInTheDocument();
  });

  it("given the switch is turned Off and saved > then the save sends an empty cap (no cap)", async () => {
    renderCashback({ max_cap: 50, currency: "THB" });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    await userEvent.click(cashback().getByRole("switch", { name: "Max cap" }));
    // #2850 follow-up: Off is no SHOP cap; the platform-wide safety cap still applies.
    expect(
      cashback().getByText(
        "Off — no shop cap. A platform-wide safety cap still applies.",
      ),
    ).toBeInTheDocument();
    expect(cashback().queryByText(/full cashback/)).toBeNull();
    await userEvent.click(
      cashback().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    expect(lastPatchBody()?.get("max_cap")).toBe("");
  });

  it("given the switch is On > then the amount box shows the shop's currency, and saving sends the amount", async () => {
    renderCashback({ max_cap: 0, currency: "USD" });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    await userEvent.click(cashback().getByRole("switch", { name: "Max cap" }));
    expect(cashback().getByText("USD")).toBeInTheDocument();
    await userEvent.type(
      cashback().getByRole("textbox", { name: "Max cap amount" }),
      "25",
    );
    await userEvent.click(
      cashback().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    expect(lastPatchBody()?.get("max_cap")).toBe("25");
  });

  it("given a decimal amount like 7.5 or 0.5 > then the box keeps the dot and saving sends the exact amount", async () => {
    for (const typed of ["7.5", "0.5"]) {
      mocks.patch.mockClear();
      const view = renderCashback({ max_cap: 50, currency: "USD" });
      await userEvent.click(cashback().getByRole("button", { name: "Edit" }));
      const amount = cashback().getByRole("textbox", {
        name: "Max cap amount",
      });
      await userEvent.clear(amount);
      await userEvent.type(amount, typed);
      expect(amount).toHaveValue(typed);
      await userEvent.click(
        cashback().getByRole("button", { name: "Save changes" }),
      );

      await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
      expect(lastPatchBody()?.get("max_cap")).toBe(typed);
      view.unmount();
    }
  });

  it("given letters typed into the amount > then they are ignored", async () => {
    renderCashback({ max_cap: 50, currency: "THB" });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));
    const amount = cashback().getByRole("textbox", { name: "Max cap amount" });

    await userEvent.type(amount, "x1e");

    expect(amount).toHaveValue("501");
  });

  it("given the switch is On with no amount > then Save is refused with a plain message and nothing is sent", async () => {
    renderCashback({ max_cap: 50, currency: "THB" });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    await userEvent.clear(
      cashback().getByRole("textbox", { name: "Max cap amount" }),
    );
    await userEvent.click(
      cashback().getByRole("button", { name: "Save changes" }),
    );

    expect(
      cashback().getByText("Enter a Max cap above 0, or switch Max cap Off."),
    ).toBeInTheDocument();
    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
