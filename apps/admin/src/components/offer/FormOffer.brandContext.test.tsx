// @vitest-environment happy-dom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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

const BRAND = {
  brandName: "Shopee",
  country: "TH",
  href: "/brands/brand/b-shopee/TH",
};

function renderForm(brandContext?: typeof BRAND, pageLayout?: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const loaded = { ...offer(), extra_store: true, is_platform: true };
  function Harness() {
    const [current, setCurrent] = useState<OfferRequestForm>({
      ...form(),
      extra_store: true,
      is_platform: true,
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
        brandContext={brandContext}
        pageLayout={pageLayout}
      />
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
}

const brandSection = () =>
  within(document.getElementById("offer-section-brand") as HTMLElement);

describe("FormOffer > programme of a brand", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => cleanup());

  it("given a brand > then the section is Programme status and the brand-level fields are gone", () => {
    renderForm(BRAND);
    const section = brandSection();

    expect(
      section.getByRole("heading", { name: "Programme status" }),
    ).toBeInTheDocument();
    expect(section.queryByText("Name of offer")).toBeNull();
    expect(section.queryByText("Brand category")).toBeNull();
    expect(section.queryByText("Active tags")).toBeNull();
    expect(section.getByText("Lookup slug")).toBeInTheDocument();
  });

  it("given a brand > then editing shows only the Live switch and the slug", async () => {
    renderForm(BRAND);
    await userEvent.click(brandSection().getByRole("button", { name: "Edit" }));
    const section = brandSection();

    expect(section.getByText("Live")).toBeInTheDocument();
    expect(section.queryByText("Top Brands")).toBeNull();
    expect(section.queryByText("Platform brand")).toBeNull();
    expect(section.queryByText("Offer tags (merchandising)")).toBeNull();
    expect(
      section.queryByRole("textbox", { name: /Name of offer/ }),
    ).toBeNull();
  });

  it("given a brand > then switching Live off still saves through the programme save", async () => {
    renderForm(BRAND);
    await userEvent.click(brandSection().getByRole("button", { name: "Edit" }));
    const [live] = brandSection().getAllByRole("switch");
    await userEvent.click(live);
    await userEvent.click(
      brandSection().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = mocks.patch.mock.calls.at(-1)?.[1] as FormData;
    expect(body.get("disabled")).toBe("true");
  });

  it("given a brand > then the programme save leaves the brand-wide fields alone (they are set on the brand page)", async () => {
    renderForm(BRAND);
    await userEvent.click(brandSection().getByRole("button", { name: "Edit" }));
    const [live] = brandSection().getAllByRole("switch");
    await userEvent.click(live);
    await userEvent.click(
      brandSection().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = mocks.patch.mock.calls.at(-1)?.[1] as FormData;
    expect([...body.keys()].sort()).toEqual(["disabled", "lookup_value"]);
  });

  it("given a brand > then Logos & media is not on the programme page (logo and cover belong to the brand page)", () => {
    const { container } = renderForm(BRAND);

    expect(container.querySelector("#offer-section-media")).toBeNull();
    expect(screen.queryByRole("link", { name: "Logo & Medias" })).toBeNull();
  });

  it("given no brand > then Logos & media stays as today", () => {
    const { container } = renderForm();

    expect(container.querySelector("#offer-section-media")).not.toBeNull();
  });

  it("given no brand > then Brand Info is exactly as today", () => {
    renderForm();
    const section = brandSection();

    expect(
      section.getByRole("heading", { name: "Brand Info" }),
    ).toBeInTheDocument();
    expect(section.getByText("Name of offer")).toBeInTheDocument();
  });
});

describe("FormOffer > page layout", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
  });

  afterEach(() => cleanup());

  it("given the brand page layout > then there is no Edit offer frame, only the sections", () => {
    renderForm(undefined, true);

    expect(screen.queryByText("Edit offer")).toBeNull();
    expect(screen.queryByText(/names, caps, tracking links/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(document.getElementById("offer-section-brand")).not.toBeNull();
    expect(
      screen.getByRole("navigation", { name: "Jump to form section" }),
    ).toBeInTheDocument();
  });

  it("given the brand page layout > then Logos & media is not in the form; the logo and cover are edited on the header", () => {
    renderForm(undefined, true);

    expect(document.getElementById("offer-section-media")).toBeNull();
    expect(screen.queryByRole("button", { name: "Logo & Medias" })).toBeNull();
  });

  it("given the editor elsewhere > then it keeps its Edit offer frame", () => {
    renderForm();

    expect(screen.getByText("Edit offer")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});
