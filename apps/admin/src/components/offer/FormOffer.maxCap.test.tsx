// @vitest-environment happy-dom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
 * The brand page owns `form` and hands FormOffer the setter, so the harness
 * does the same: edits and saves come back into `form` as on the page.
 * No product rows means "All product types" is on.
 */
function renderSavedBrand(saved: {
  max_cap: number | null;
  currency?: string;
  cap_currency?: "THB" | "USD";
  commission_store?: number;
  product_types?: OfferProductTypeEntry[];
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const productTypes = saved.product_types ?? [];
  const allProductTypes = productTypes.length === 0;
  const commission = saved.commission_store ?? 2.45;
  const loaded = offer({
    max_cap: saved.max_cap,
    currency: saved.currency ?? "THB",
    ...(saved.cap_currency ? { cap_currency: saved.cap_currency } : {}),
    commission_store: commission,
    all_product_types: allProductTypes,
    product_types: productTypes,
  });
  function Harness() {
    const [current, setCurrent] = useState<OfferRequestForm>(
      form({
        max_cap: saved.max_cap,
        commission_store: commission,
        all_product_types: allProductTypes,
        product_types: productTypes,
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

const maxCapSwitch = () => cashback().getByRole("switch", { name: "Max cap" });

/** Found by name, so the same lookup reaches main's bare box. */
const maxCapBox = () =>
  document.querySelector<HTMLInputElement>(
    '#offer-section-cashback input[name="max_cap"]',
  );

const lastPatchBody = () =>
  mocks.patch.mock.calls.at(-1)?.[1] as FormData | undefined;

const OFF_COPY = "Off: no shop cap, so the platform-wide safety cap applies.";
const REQUIRED = "Enter a Max cap above 0, or switch Max cap Off.";
const DOT_COPY =
  "Use a dot for decimals and no thousands separator, for example 7.5 or 1000.";

const edit = () =>
  userEvent.click(cashback().getByRole("button", { name: "Edit" }));
const save = () =>
  userEvent.click(cashback().getByRole("button", { name: "Save changes" }));

// #2849: the classic brand edit card uses the same Max cap switch as Create
// brand. A touched cap saves 0 for Off and exactly the typed amount for On;
// an untouched one is saved as it was loaded.
describe("FormOffer > the edit card's Max cap is a switch with its currency (#2849)", () => {
  beforeEach(() => {
    mocks.fee.feePercent = 30;
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => cleanup());

  it("given a saved cap of 50 > when the admin clears it and types 7.5 > then Save sends exactly 7.5, not 75", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();
    expect(maxCapBox()).not.toBeNull();

    await userEvent.clear(maxCapBox() as HTMLInputElement);
    await userEvent.type(maxCapBox() as HTMLInputElement, "7.5");
    expect(maxCapBox()?.value).toBe("7.5");
    await save();

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(lastPatchBody()?.get("max_cap")).toBe("7.5");
  });

  it("given a saved cap of 50 > when the admin switches Max cap Off and saves > then Save sends 0, which the API reads as Off, and the card says Off", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();

    await userEvent.click(maxCapSwitch());
    expect(cashback().getByText(OFF_COPY)).toBeInTheDocument();
    expect(maxCapBox()).toBeNull();
    await save();

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(lastPatchBody()?.get("max_cap")).toBe("0");
    await waitFor(() =>
      expect(
        cashback().getByRole("button", { name: "Edit" }),
      ).toBeInTheDocument(),
    );
    expect(cashback().getByText(OFF_COPY)).toBeInTheDocument();
  });

  it("given a saved cap of 50 on a THB shop > then the card reads 50 THB, and Edit shows the switch On with 50 and THB", async () => {
    renderSavedBrand({ max_cap: 50 });

    expect(cashback().getByText("50 THB")).toBeInTheDocument();
    await edit();
    expect(maxCapSwitch()).toHaveAttribute("aria-checked", "true");
    expect(maxCapBox()?.value).toBe("50");
    expect(cashback().getByTestId("offer-max-cap-currency")).toHaveTextContent(
      "THB",
    );
  });

  it("given a shop that pays in SGD > then the cap is labelled USD, the currency it is checked in", async () => {
    renderSavedBrand({ max_cap: 12.5, currency: "SGD" });

    expect(cashback().getByText("12.5 USD")).toBeInTheDocument();
    await edit();
    expect(cashback().getByTestId("offer-max-cap-currency")).toHaveTextContent(
      "USD",
    );
  });

  it.each([null, 0])(
    "given a saved cap of %p > then the card reads Off, and Edit shows the switch Off with no amount box",
    async (saved) => {
      renderSavedBrand({ max_cap: saved });

      expect(cashback().getByText(OFF_COPY)).toBeInTheDocument();
      await edit();
      expect(maxCapSwitch()).toHaveAttribute("aria-checked", "false");
      expect(maxCapBox()).toBeNull();
    },
  );

  it("given the switch On with no amount, 0 or 0.00 > then Save is refused with a plain message and nothing is sent", async () => {
    for (const typed of ["", "0", "0.00"]) {
      mocks.patch.mockClear();
      const view = renderSavedBrand({ max_cap: null });
      await edit();
      await userEvent.click(maxCapSwitch());
      if (typed) {
        await userEvent.type(maxCapBox() as HTMLInputElement, typed);
      }

      await save();

      expect(cashback().getByText(REQUIRED)).toBeInTheDocument();
      expect(mocks.patch).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it("given text that is not an amount ('1e3', '5abc', '1.234') pasted in > then the box keeps the saved 50", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();

    for (const pasted of ["1e3", "5abc", "1.234"]) {
      fireEvent.change(maxCapBox() as HTMLInputElement, {
        target: { value: pasted },
      });
      expect(maxCapBox()?.value).toBe("50");
    }
  });

  // #2849: a comma is the decimal mark on a comma keyboard. It is shown as
  // typed and never dropped or turned into a dot, so "7,5" cannot read as 75.
  it("given a saved cap of 50 > when the admin types 7,5 > then the box shows 7,5 with the dot message, and Save is refused with nothing sent", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();

    await userEvent.clear(maxCapBox() as HTMLInputElement);
    await userEvent.type(maxCapBox() as HTMLInputElement, "7,5");
    expect(maxCapBox()?.value).toBe("7,5");
    expect(cashback().getByText(DOT_COPY)).toBeInTheDocument();
    await save();

    // After a refused Save the message shows twice: the hint and the error.
    expect(cashback().getAllByText(DOT_COPY)[0]).toBeInTheDocument();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("given '7,5' pasted into an empty box > when the admin selects all and types 7.5 > then the message goes, and Save sends 7.5, never 0.5", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();

    fireEvent.change(maxCapBox() as HTMLInputElement, {
      target: { value: "" },
    });
    fireEvent.change(maxCapBox() as HTMLInputElement, {
      target: { value: "7,5" },
    });
    expect(maxCapBox()?.value).toBe("7,5");
    expect(cashback().getByText(DOT_COPY)).toBeInTheDocument();

    await userEvent.type(maxCapBox() as HTMLInputElement, "7.5", {
      initialSelectionStart: 0,
      initialSelectionEnd: 3,
    });
    expect(maxCapBox()?.value).toBe("7.5");
    expect(cashback().queryByText(DOT_COPY)).toBeNull();
    await save();

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(lastPatchBody()?.get("max_cap")).toBe("7.5");
  });

  it("given '7,5' in the box > when the admin backspaces twice > then '7,' keeps the message and '7' clears it", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();

    fireEvent.change(maxCapBox() as HTMLInputElement, {
      target: { value: "7,5" },
    });
    expect(maxCapBox()?.value).toBe("7,5");

    await userEvent.type(maxCapBox() as HTMLInputElement, "{Backspace}", {
      initialSelectionStart: 3,
      initialSelectionEnd: 3,
    });
    expect(maxCapBox()?.value).toBe("7,");
    expect(cashback().getByText(DOT_COPY)).toBeInTheDocument();

    await userEvent.type(maxCapBox() as HTMLInputElement, "{Backspace}", {
      initialSelectionStart: 2,
      initialSelectionEnd: 2,
    });
    expect(maxCapBox()?.value).toBe("7");
    expect(cashback().queryByText(DOT_COPY)).toBeNull();
  });

  it("given a saved cap of 50 > when the admin types 1,000 > then the box shows 1,000 with the dot message, and Save is refused, so nothing is saved as 1 or 1000", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();

    await userEvent.clear(maxCapBox() as HTMLInputElement);
    await userEvent.type(maxCapBox() as HTMLInputElement, "1,000");
    expect(maxCapBox()?.value).toBe("1,000");
    expect(cashback().getByText(DOT_COPY)).toBeInTheDocument();
    await save();

    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("given '7,5' in the box > when the admin switches Off and then On > then the box is empty with no message, and digits type in", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();
    await userEvent.clear(maxCapBox() as HTMLInputElement);
    await userEvent.type(maxCapBox() as HTMLInputElement, "7,5");
    expect(cashback().getByText(DOT_COPY)).toBeInTheDocument();

    await userEvent.click(maxCapSwitch());
    await userEvent.click(maxCapSwitch());

    expect(maxCapBox()?.value).toBe("");
    expect(cashback().queryByText(DOT_COPY)).toBeNull();
    await userEvent.type(maxCapBox() as HTMLInputElement, "75");
    expect(maxCapBox()?.value).toBe("75");
    await save();

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(lastPatchBody()?.get("max_cap")).toBe("75");
  });

  it("given the admin switches Off and then cancels > then a fresh Edit shows the saved 50 On again", async () => {
    renderSavedBrand({ max_cap: 50 });
    await edit();
    await userEvent.click(maxCapSwitch());

    await userEvent.click(cashback().getByRole("button", { name: "Cancel" }));
    expect(cashback().getByText("50 THB")).toBeInTheDocument();
    await edit();

    expect(maxCapSwitch()).toHaveAttribute("aria-checked", "true");
    expect(maxCapBox()?.value).toBe("50");
  });

  it("PIN: given a legacy cap the 7-digit rule refuses (12345678), left untouched > then a commission save resends it unchanged", async () => {
    renderSavedBrand({
      max_cap: 12345678,
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });
    await edit();
    await save();

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(lastPatchBody()?.get("max_cap")).toBe("12345678");
    expect(lastPatchBody()?.get("commission_store")).toBe("1.47");
  });

  it("PIN: given no saved cap, left untouched > then a commission save sends no max_cap, as before", async () => {
    renderSavedBrand({
      max_cap: null,
      commission_store: 2.45,
      product_types: [{ name: "Grocery", commission_info: "1.47" }],
    });
    await edit();
    await save();

    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(lastPatchBody()?.has("max_cap")).toBe(false);
    expect(lastPatchBody()?.get("commission_store")).toBe("1.47");
  });

  it("given a cap of 500 typed in THB on a program a dry-run moved to USD > then the card reads 500 THB, and Edit types a new cap in USD, saying to clear both caps first only while the currency guard is on (#5438 slice 3, review round 3, L3; round 4, Low 3)", async () => {
    renderSavedBrand({ max_cap: 500, currency: "USD", cap_currency: "THB" });

    expect(cashback().getByText("500 THB")).toBeInTheDocument();
    expect(cashback().queryByText("500 USD")).toBeNull();
    await edit();
    expect(cashback().getByTestId("offer-max-cap-currency")).toHaveTextContent(
      "USD",
    );
    expect(
      cashback().getByText(
        "The saved caps were typed in THB. Type them again in USD; while the currency guard is on, clear both caps and save first.",
      ),
    ).toBeInTheDocument();
  });

  it("given a cap whose currency matches the program > then Edit adds no clear-first line", async () => {
    renderSavedBrand({ max_cap: 50, currency: "THB", cap_currency: "THB" });

    await edit();
    expect(cashback().queryByText(/The saved caps were typed in/)).toBeNull();
  });

  it("given caps typed in USD on a program a dry-run moved back to THB > then the line names those two currencies (round 4, Low 3)", async () => {
    renderSavedBrand({ max_cap: 15, currency: "THB", cap_currency: "USD" });

    expect(cashback().getByText("15 USD")).toBeInTheDocument();
    await edit();
    expect(
      cashback().getByText(
        "The saved caps were typed in USD. Type them again in THB; while the currency guard is on, clear both caps and save first.",
      ),
    ).toBeInTheDocument();
  });
});
