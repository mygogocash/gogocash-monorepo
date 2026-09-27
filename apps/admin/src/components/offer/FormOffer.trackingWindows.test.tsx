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

function renderWindows(
  offerFields: Partial<Offer> & Record<string, unknown>,
  formFields: Partial<OfferRequestForm> = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const loaded = { ...offer(), ...offerFields } as Offer;
  function Harness() {
    const [current, setCurrent] = useState<OfferRequestForm>({
      ...form(),
      ...formFields,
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
      />
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
}

const windows = () =>
  within(
    document.getElementById("offer-section-tracking-period") as HTMLElement,
  );

const lastPatchBody = () =>
  mocks.patch.mock.calls.at(-1)?.[1] as FormData | undefined;

const PARTNER = { validation_terms: 30, payment_terms: 60 };

describe("FormOffer > one Auto/Manual setting for the tracking and confirm windows", () => {
  beforeEach(() => {
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => cleanup());

  it("given the card in edit > then there is one Auto/Manual choice for both windows, not one per window", async () => {
    renderWindows(PARTNER);
    await userEvent.click(windows().getByRole("button", { name: "Edit" }));

    const radios = windows().getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(
      windows().getByRole("radio", {
        name: "Auto — partner validation and payment terms",
      }),
    ).toBeChecked();
    expect(
      windows().getByRole("radio", {
        name: "Manual — set both for this brand",
      }),
    ).not.toBeChecked();
    expect(windows().queryByText("Tracking window")).toBeNull();
    expect(windows().queryByText("Confirm window")).toBeNull();
  });

  it("given Manual is chosen > then both day boxes appear, filled with the windows used today", async () => {
    renderWindows(PARTNER);
    await userEvent.click(windows().getByRole("button", { name: "Edit" }));

    await userEvent.click(
      windows().getByRole("radio", {
        name: "Manual — set both for this brand",
      }),
    );

    expect(windows().getByLabelText("Tracking window (days)")).toHaveValue(30);
    expect(windows().getByLabelText("Confirm window (days)")).toHaveValue(60);
  });

  it("given Manual with new days > then saving pins both windows together", async () => {
    renderWindows(PARTNER);
    await userEvent.click(windows().getByRole("button", { name: "Edit" }));
    await userEvent.click(
      windows().getByRole("radio", {
        name: "Manual — set both for this brand",
      }),
    );
    const tracking = windows().getByLabelText("Tracking window (days)");
    await userEvent.clear(tracking);
    await userEvent.type(tracking, "14");
    await userEvent.click(
      windows().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = lastPatchBody();
    expect(body?.get("tracking_period_mode")).toBe("manual");
    expect(body?.get("tracking_mode")).toBe("manual");
    expect(body?.get("confirm_mode")).toBe("manual");
    expect(body?.get("tracking_days")).toBe("14");
    expect(body?.get("confirm_days")).toBe("60");
  });

  it("given Auto is chosen > then saving sets both windows back to the partner terms, with no day counts", async () => {
    renderWindows(PARTNER, {
      tracking_period_mode: "manual",
      tracking_mode: "manual",
      confirm_mode: "manual",
      tracking_days: 14,
      confirm_days: 45,
    });
    await userEvent.click(windows().getByRole("button", { name: "Edit" }));

    await userEvent.click(
      windows().getByRole("radio", {
        name: "Auto — partner validation and payment terms",
      }),
    );
    await userEvent.click(
      windows().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = lastPatchBody();
    expect(body?.get("tracking_period_mode")).toBe("auto");
    expect(body?.get("tracking_mode")).toBe("auto");
    expect(body?.get("confirm_mode")).toBe("auto");
    expect(body?.get("tracking_days")).toBeNull();
    expect(body?.get("confirm_days")).toBeNull();
  });

  it("given an offer saved earlier with only the confirm window pinned > then it reads Manual, and saving keeps both windows' numbers", async () => {
    renderWindows(PARTNER, {
      tracking_period_mode: "manual",
      tracking_mode: "auto",
      confirm_mode: "manual",
      tracking_days: null,
      confirm_days: 45,
    });
    await userEvent.click(windows().getByRole("button", { name: "Edit" }));

    expect(
      windows().getByRole("radio", {
        name: "Manual — set both for this brand",
      }),
    ).toBeChecked();
    await userEvent.click(
      windows().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = lastPatchBody();
    expect(body?.get("tracking_mode")).toBe("manual");
    expect(body?.get("confirm_mode")).toBe("manual");
    // The window that followed the partner keeps the number customers saw.
    expect(body?.get("tracking_days")).toBe("30");
    expect(body?.get("confirm_days")).toBe("45");
  });

  it("given the combined 2-step flow on Manual > then its one day box is the window customers see, and both windows are pinned", async () => {
    renderWindows(PARTNER, { flow_type: "two_step" });
    await userEvent.click(windows().getByRole("button", { name: "Edit" }));
    await userEvent.click(
      windows().getByRole("radio", {
        name: "Manual — set both for this brand",
      }),
    );
    expect(windows().queryByLabelText("Tracking window (days)")).toBeNull();
    const combined = windows().getByLabelText(
      "Tracking and confirm window (days)",
    );
    await userEvent.clear(combined);
    await userEvent.type(combined, "21");
    await userEvent.click(
      windows().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const body = lastPatchBody();
    expect(body?.get("tracking_mode")).toBe("manual");
    expect(body?.get("confirm_mode")).toBe("manual");
    expect(body?.get("confirm_days")).toBe("21");
    // Hidden in 2-step; kept for a later switch back to 3 steps.
    expect(body?.get("tracking_days")).toBe("30");
  });
});
