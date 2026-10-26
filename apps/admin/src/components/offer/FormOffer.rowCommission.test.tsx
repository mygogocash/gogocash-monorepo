// @vitest-environment happy-dom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import type {
  Offer,
  OfferProductTypeEntry,
  OfferRequestForm,
} from "@/types/api";
import FormOffer from "./FormOffer";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  fetchOffers: vi.fn(),
  fee: { feePercent: 30, isFallback: false },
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

function offer(overrides: Partial<Offer>): Offer {
  return {
    _id: "offer-1",
    offer_id: 1,
    __v: 0,
    categories: "Shopping",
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
    lookup_value: "offer-1",
    marketplace_store_offer: false,
    merchant_id: 1,
    merchant_domains: ["merchant.example"],
    offer_name: "Lotus's",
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
    offer_name_display: "Lotus's",
    commission_store: 2.45,
    max_cap: null,
    banner_mobile: "",
    extra_store: false,
    ...overrides,
  };
}

function form(overrides: Partial<OfferRequestForm>): OfferRequestForm {
  return {
    logo_desktop: null,
    logo_mobile: null,
    banner: null,
    logo_circle: null,
    offer_name_display: "Lotus's",
    lookup_value: "offer-1",
    disabled: false,
    max_cap: null,
    commission_store: 2.45,
    competitor_rates: [],
    commission_entry_mode: "auto",
    id: "offer-1",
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
    ...overrides,
  };
}

/**
 * The brand page owns `form` in its own state and hands FormOffer the setter,
 * so the harness does the same: row edits and saves come back into `form`
 * exactly as they do on the page.
 */
function renderSavedBrand(saved: {
  commission_store: number;
  product_types: OfferProductTypeEntry[];
  all_product_types?: boolean;
  commission_entry_mode?: OfferRequestForm["commission_entry_mode"];
  /** A programme grouped under a brand page (#3702). */
  brandContext?: { brandName: string; country: string; href: string };
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const allProductTypes = saved.all_product_types ?? false;
  const loaded = offer({
    commission_store: saved.commission_store,
    all_product_types: allProductTypes,
    product_types: saved.product_types,
  });
  function Harness() {
    const [current, setCurrent] = useState<OfferRequestForm>(
      form({
        commission_store: saved.commission_store,
        all_product_types: allProductTypes,
        product_types: saved.product_types,
        commission_entry_mode: saved.commission_entry_mode ?? "auto",
      }),
    );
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
        brandContext={saved.brandContext}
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

const allProductTypesSwitch = () =>
  cashback().getByRole("switch", { name: "All product types" });

const rawCommission = () =>
  document.querySelector<HTMLInputElement>(
    '#offer-section-cashback input[name="commission_raw"]',
  )?.value;

const netCommission = () =>
  document.querySelector<HTMLInputElement>(
    '#offer-section-cashback input[name="commission_store"]',
  )?.value;

const lastPatchBody = () =>
  mocks.patch.mock.calls.at(-1)?.[1] as FormData | undefined;

/**
 * React only rethrows #301 when it cannot recover. On a page that has already
 * rendered once it retries the whole root and logs instead, so the loop is
 * still there, just quiet. Fail on the log as well as on the throw.
 */
const RENDER_LOOP_LOG =
  /Too many re-renders|error during concurrent rendering|Cannot update a component/;
const renderLoopLogs = () =>
  consoleError.mock.calls.filter((call) =>
    RENDER_LOOP_LOG.test(call.map(String).join(" ")),
  );
let consoleError: MockInstance<typeof console.error>;

describe("FormOffer > headline rate on a brand with per-row rates (#2884)", () => {
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error");
    mocks.fee.feePercent = 30;
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => {
    cleanup();
    consoleError.mockRestore();
  });

  it("given a saved headline above the highest row (Lotus's 2.45 vs 1.47) > then the page opens showing the highest row", () => {
    expect(() =>
      renderSavedBrand({
        commission_store: 2.45,
        product_types: [
          { name: "Grocery", commission_info: "1.47" },
          { name: "Home", commission_info: "0.7" },
        ],
      }),
    ).not.toThrow();

    expect(cashback().getByText("1.47")).toBeInTheDocument();
    expect(cashback().getByText("2.1")).toBeInTheDocument();
    expect(renderLoopLogs()).toEqual([]);
  });

  it("given a saved headline below the highest row (KKday 4.9 vs 5.88) > then the page opens showing the highest row", () => {
    expect(() =>
      renderSavedBrand({
        commission_store: 4.9,
        product_types: [{ name: "Tours", commission_info: "5.88" }],
      }),
    ).not.toThrow();

    expect(cashback().getByText("5.88")).toBeInTheDocument();
    expect(renderLoopLogs()).toEqual([]);
  });

  it("given a programme on a brand page whose headline differs from its programme rows (Supersports 4.1 vs 4.16) > then it opens without a render loop and saves nothing", () => {
    expect(() =>
      renderSavedBrand({
        commission_store: 4.1,
        product_types: [
          { name: "Shoes", commission_info: "4.16" },
          { name: "Apparel", commission_info: "2.5" },
        ],
        brandContext: {
          brandName: "Supersports",
          country: "TH",
          href: "/brands/brand/brand-1/TH",
        },
      }),
    ).not.toThrow();

    expect(cashback().getByText("4.16")).toBeInTheDocument();
    expect(
      cashback().getByText(
        /Customers still see the saved 4\.1% until Cashback is saved\./,
      ),
    ).toBeInTheDocument();
    expect(mocks.patch).not.toHaveBeenCalled();
    expect(renderLoopLogs()).toEqual([]);
  });

  it("given a headline that already matches the highest row (HomePro 1.7) > then the page opens as before", () => {
    renderSavedBrand({
      commission_store: 1.7,
      product_types: [{ name: "Tools", commission_info: "1.7" }],
    });

    expect(cashback().getByText("1.7")).toBeInTheDocument();
    expect(renderLoopLogs()).toEqual([]);
  });

  it("given a mismatched brand > then the hint says customers still see the saved rate", () => {
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });

    expect(
      cashback().getByText(
        /Customers still see the saved 2\.45% until Cashback is saved\./,
      ),
    ).toBeInTheDocument();
  });

  it("given a matching brand > then the hint has no saved-rate warning", () => {
    renderSavedBrand({
      commission_store: 1.7,
      product_types: [{ name: "Tools", commission_info: "1.7" }],
    });

    expect(cashback().queryByText(/Customers still see/)).toBeNull();
  });

  it("given a mismatched brand is only opened > then nothing is saved", () => {
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });

    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("given a mismatched brand > when the admin opens Edit > then Save is ready and saves the highest row as the headline", async () => {
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    expect(netCommission()).toBe("1.47");
    await userEvent.click(
      cashback().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    expect(lastPatchBody()?.get("commission_store")).toBe("1.47");
    expect(lastPatchBody()?.get("all_product_types")).toBe("false");
    expect(renderLoopLogs()).toEqual([]);
  });

  it("given a matching brand > when the admin opens Edit and changes nothing > then Save stays off", async () => {
    renderSavedBrand({
      commission_store: 1.7,
      product_types: [{ name: "Tools", commission_info: "1.7" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    expect(
      cashback().getByRole("button", { name: "No changes" }),
    ).toBeDisabled();
  });

  it("given an admin adds a row above the current highest > then the page stays up and the headline follows the new row", async () => {
    renderSavedBrand({
      commission_store: 1.7,
      product_types: [{ name: "Tools", commission_info: "1.7" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    await userEvent.type(
      cashback().getByLabelText("Product type name"),
      "Electronics",
    );
    await userEvent.type(
      cashback().getByRole("textbox", { name: "Raw %" }),
      "10",
    );
    await userEvent.click(cashback().getByRole("button", { name: "Add" }));

    expect(netCommission()).toBe("7");
    expect(renderLoopLogs()).toEqual([]);
    await userEvent.click(
      cashback().getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    expect(lastPatchBody()?.get("commission_store")).toBe("7");
  });

  it("given a mismatched brand > when the admin turns All product types on > then the single rate starts from the highest row", async () => {
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    await userEvent.click(
      cashback().getByRole("switch", { name: "All product types" }),
    );

    expect(netCommission()).toBe("1.47");
    expect(
      document.querySelector<HTMLInputElement>(
        '#offer-section-cashback input[name="commission_raw"]',
      )?.value,
    ).toBe("2.1");
    expect(renderLoopLogs()).toEqual([]);
  });

  it("given a mismatched brand > when the admin saves > then the warning clears and a fresh Edit has nothing to save", async () => {
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));
    await userEvent.click(
      cashback().getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() =>
      expect(cashback().queryByText(/Customers still see/)).toBeNull(),
    );
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));
    expect(
      cashback().getByRole("button", { name: "No changes" }),
    ).toBeDisabled();
  });

  it("given a mismatched brand > when the admin turns All product types on and off again without saving > then the warning still names the saved rate", async () => {
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    await userEvent.click(allProductTypesSwitch());
    await userEvent.click(allProductTypesSwitch());

    expect(
      cashback().getByText(
        /Customers still see the saved 2\.45% until Cashback is saved\./,
      ),
    ).toBeInTheDocument();
  });

  it("given a mismatched brand in Manual mode > then the Manual rate shows the highest row, and carries over when All product types is turned on", async () => {
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
      commission_entry_mode: "manual",
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    expect(netCommission()).toBe("1.47");
    await userEvent.click(allProductTypesSwitch());
    expect(netCommission()).toBe("1.47");
    expect(renderLoopLogs()).toEqual([]);
  });

  it("given a Manual rate changed by the carry-over > when the admin cancels > then the Manual box shows the saved rate again", async () => {
    renderSavedBrand({
      commission_store: 3,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
      all_product_types: true,
      commission_entry_mode: "manual",
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));
    await userEvent.click(allProductTypesSwitch());
    await userEvent.click(allProductTypesSwitch());
    expect(netCommission()).toBe("1.47");

    await userEvent.click(cashback().getByRole("button", { name: "Cancel" }));
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    expect(netCommission()).toBe("3");
  });

  it("given a Fee Structure fee other than 30% > then Raw % is worked back from the highest row with that fee", async () => {
    mocks.fee.feePercent = 20;
    renderSavedBrand({
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));

    expect(rawCommission()).toBe("1.84");
    expect(netCommission()).toBe("1.47");
  });
});

describe("FormOffer > a cash product type asks for the member amount (#3129)", () => {
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error");
    mocks.fee.feePercent = 30;
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => {
    cleanup();
    consoleError.mockRestore();
  });

  /** Opens Edit on the cashback section and types a new product type name. */
  async function startProductType() {
    renderSavedBrand({
      commission_store: 1.7,
      product_types: [{ name: "Tools", commission_info: "1.7" }],
    });
    await userEvent.click(cashback().getByRole("button", { name: "Edit" }));
    await userEvent.type(
      cashback().getByLabelText("Product type name"),
      "1-month plan",
    );
  }

  it("L1: given Cash on a new product type > then the box asks for the member amount after the 30% fee and shows the worked example", async () => {
    await startProductType();
    await userEvent.click(cashback().getByRole("button", { name: "Cash" }));

    expect(
      cashback().getByRole("textbox", {
        name: "Member amount (after 30% fee)",
      }),
    ).toBeInTheDocument();
    expect(
      cashback().getByText(
        "Members see this amount exactly as typed. Enter what the member receives after the 30% fee, cut to 2 decimals (partner USD 9.10 → USD 6.37).",
      ),
    ).toBeInTheDocument();
    expect(cashback().queryByRole("textbox", { name: "Amount" })).toBeNull();
  });

  it("L1g: given Cashback % (the default) > then the member-amount example is not shown", async () => {
    await startProductType();

    expect(
      cashback().queryByText(/Members see this amount exactly as typed/),
    ).toBeNull();
  });

  it("L2: given a 25% fee > then the box is labelled for 25% and the example cuts 6.825 to USD 6.82", async () => {
    mocks.fee.feePercent = 25;
    await startProductType();
    await userEvent.click(cashback().getByRole("button", { name: "Cash" }));

    expect(
      cashback().getByRole("textbox", {
        name: "Member amount (after 25% fee)",
      }),
    ).toBeInTheDocument();
    expect(cashback().getByText(/USD 6\.82/)).toBeInTheDocument();
  });

  it("L3: given a member amount of 6.37 in USD > then the row is saved as typed, with no fee taken off", async () => {
    await startProductType();
    await userEvent.click(cashback().getByRole("button", { name: "Cash" }));
    await userEvent.type(
      document.getElementById("offer-pt-draft-amount")!,
      "6.37",
    );
    await userEvent.selectOptions(
      cashback().getByRole("combobox", { name: "Currency" }),
      "USD",
    );
    await userEvent.click(cashback().getByRole("button", { name: "Add" }));
    await userEvent.click(
      cashback().getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());

    const rows = JSON.parse(String(lastPatchBody()?.get("product_types")));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: "Tools", commission_info: "1.7" });
    expect(rows[1]).toMatchObject({
      name: "1-month plan",
      pay_in: "cash",
      commission_info: "",
      amount: 6.37,
      currency: "USD",
    });
  });
});
