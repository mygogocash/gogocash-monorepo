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
  RemoteOrBlobImage: (props: { alt: string }) => <span>{props.alt}</span>,
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

/*
 * #4365, review round 4, finding M1: production admins edit a program on this
 * form (the redesign `brands` piece is off there). The payout counts the
 * upsize Max cap like the base Max cap: in THB on a THB (or blank) program
 * and in USD on any other, because a purchase in any other currency is
 * converted to USD when it comes in. The form showed the upsize cap with no
 * currency, pointed the admin at the partner cap it prints in the program's
 * own currency, and saved no currency, so 140000 typed from a "200,000 VND"
 * partner cap paid out as a 140,000 USD cap. The field now reads in the cap's
 * currency, and the save sends that currency with a positive cap, so the API
 * checks the currency the admin was shown (`checkAdminV2UpsizeMaxCapCurrency`).
 */

function offer(currency: string): Offer {
  return {
    ...({ partner_max_cap: 200000 } as object),
    _id: "offer-1",
    offer_id: 1,
    __v: 0,
    categories: "Shopping",
    commission_tracking: "",
    commissions: [],
    countries: "Vietnam",
    currency,
    datetime_created: new Date("2026-01-01"),
    datetime_updated: new Date("2026-01-01"),
    description: "",
    directory_page: "",
    is_require_approval: 0,
    logo: "",
    lookup_value: "offer-1",
    marketplace_store_offer: false,
    merchant_id: 1,
    offer_name: "Shopee VN - CPS",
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
    offer_name_display: "Shopee VN",
    commission_store: 7,
    max_cap: null,
    banner_mobile: "",
    extra_store: false,
  };
}

/** An upsize event for every product, with no Max cap unless one is given. */
function form(overrides: Partial<OfferRequestForm> = {}): OfferRequestForm {
  return {
    logo_desktop: null,
    logo_mobile: null,
    banner: null,
    logo_circle: null,
    offer_name_display: "Shopee VN",
    lookup_value: "offer-1",
    disabled: false,
    max_cap: null,
    commission_store: 7,
    competitor_rates: [],
    commission_entry_mode: "auto",
    id: "offer-1",
    banner_mobile: null,
    extra_store: false,
    upsize_start_date: "2026-12-01",
    upsize_end_date: "2026-12-10",
    upsize_start_time: "00:00",
    upsize_end_time: "23:59",
    upsize_special_commission: 10,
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

/** The brand page owns `form`; edits and saves come back into it. */
function renderProgram(
  currency: string,
  saved: Partial<OfferRequestForm> = {},
  capCurrency?: "THB" | "USD",
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const program = {
    ...offer(currency),
    ...(capCurrency ? { cap_currency: capCurrency } : {}),
  };
  function Harness() {
    const [current, setCurrent] = useState(form(saved));
    return (
      <FormOffer
        fetchOffers={mocks.fetchOffers}
        openModal={program}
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

const upsize = () =>
  within(document.getElementById("offer-section-upsize") as HTMLElement);

const edit = () =>
  userEvent.click(upsize().getByRole("button", { name: "Edit" }));
const save = () =>
  userEvent.click(upsize().getByRole("button", { name: "Save changes" }));

/** The upsize cap's amount box, found by name so RED reaches main's bare box. */
const capBox = () =>
  document.querySelector<HTMLInputElement>(
    '#offer-section-upsize input[name="upsize_max_cap"]',
  ) as HTMLInputElement;

/** The multipart body of the one PATCH the save sent. */
async function savedBody(): Promise<FormData> {
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
  // #6498: the upsize saves through the upsize-only save.
  expect(mocks.patch.mock.calls[0]?.[0]).toBe("/admin/offer/offer-1/upsize");
  return mocks.patch.mock.calls[0]?.[1] as FormData;
}

const HELP = "Maximum cap offered to users during the promo, in";
const RULE = "THB when the shop pays in THB, USD for any other currency.";

describe("FormOffer > the upsize Max cap is in the currency the payout counts it in (#4365)", () => {
  beforeEach(() => {
    // #6498: an upsize past its end shows as ended and Edit clears its dates,
    // so "today" is pinned before the sample upsize ends (10 Dec 2026).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 15, 10, 0));
    mocks.fee.feePercent = 30;
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each([
    [
      "VND",
      "USD",
      `${HELP} USD. Enter the value already reduced by 30% from the affiliate partner cap, converted from VND to USD.`,
    ],
    [
      "php",
      "USD",
      `${HELP} USD. Enter the value already reduced by 30% from the affiliate partner cap, converted from PHP to USD.`,
    ],
    [
      "USD",
      "USD",
      `${HELP} USD. Enter the value already reduced by 30% from the affiliate partner cap.`,
    ],
    [
      "THB",
      "THB",
      `${HELP} THB. Enter the value already reduced by 30% from the affiliate partner cap.`,
    ],
    [
      "",
      "THB",
      `${HELP} THB. Enter the value already reduced by 30% from the affiliate partner cap.`,
    ],
  ])(
    "given a program in %j > then the upsize Max cap reads in %s, and the save sends that currency with the cap",
    async (programCurrency, capCurrency, help) => {
      renderProgram(programCurrency);
      await edit();

      expect(upsize().getByText(help)).toBeInTheDocument();
      expect(
        upsize().getByTestId("offer-upsize-max-cap-currency"),
      ).toHaveTextContent(new RegExp(`^${capCurrency}$`));
      expect(upsize().getByText(RULE)).toBeInTheDocument();
      // Review round 5, finding L3: a screen reader hears the currency too.
      expect(capBox()).toHaveAccessibleName(
        `Max cap for upsize amount, in ${capCurrency}`,
      );

      await userEvent.type(capBox(), "140000");
      await save();

      const body = await savedBody();
      expect(body.get("upsize_max_cap")).toBe("140000");
      expect(body.getAll("upsize_max_cap_currency")).toEqual([capCurrency]);
    },
  );

  it("given a VND program with a saved upsize Max cap of 25 > when the admin clears it > then the save sends no currency, as clearing needs none", async () => {
    renderProgram("VND", { upsize_max_cap: 25 });
    await edit();
    expect(capBox()).toHaveValue(25);

    await userEvent.clear(capBox());
    await save();

    const body = await savedBody();
    expect(body.get("upsize_max_cap")).toBe("");
    expect(body.has("upsize_max_cap_currency")).toBe(false);
  });

  it("given a VND program with a saved upsize Max cap of 25 > then the saved event reads 25.00 USD, never VND", () => {
    renderProgram("VND", { upsize_max_cap: 25 });

    expect(upsize().getByText("Max cap: 25.00 USD")).toBeInTheDocument();
    expect(upsize().queryByText(/VND/)).toBeNull();
  });

  it("given a THB program with a saved upsize Max cap of 800 > then the saved event reads 800.00 THB", () => {
    renderProgram("THB", { upsize_max_cap: 800 });

    expect(upsize().getByText("Max cap: 800.00 THB")).toBeInTheDocument();
  });

  // Review round 5, finding L2: the amount is cut to 2 decimals, never
  // rounded (#3106), as the base Max cap prints.
  it.each([
    [99.999, "Max cap: 99.99 USD"],
    [140000, "Max cap: 140,000.00 USD"],
    [0.019, "Max cap: 0.01 USD"],
  ])(
    "given a VND program with a saved upsize Max cap of %j > then the saved event reads %j",
    (cap, line) => {
      renderProgram("VND", { upsize_max_cap: cap });

      expect(upsize().getByText(line)).toBeInTheDocument();
    },
  );

  // Review round 5, finding L2: the payout reads 0 (or none) as no upsize
  // cap, so the base Max cap applies; a currency beside it would read as a
  // cap of 0.
  it.each([[0], [null]])(
    "given a VND program with a saved upsize event and an upsize Max cap of %j > then the saved event says there is no upsize cap, with no currency",
    (cap) => {
      renderProgram("VND", { upsize_max_cap: cap });

      expect(
        upsize().getByText(
          "Max cap: No upsize cap, so the Max cap above applies",
        ),
      ).toBeInTheDocument();
      expect(upsize().queryByText(/\bUSD\b/)).toBeNull();
    },
  );

  it("given the API refuses the sent currency (the program changed since the form loaded) > then the API's words are shown and the edit stays open", async () => {
    const refused =
      "Use USD for this program's upsize Max cap: its purchases are paid out in USD.";
    // The axios client rejects with the response (`client.ts` interceptor).
    mocks.patch.mockRejectedValue({
      status: 400,
      data: { statusCode: 400, message: refused },
    });
    renderProgram("THB");
    await edit();

    await userEvent.type(capBox(), "500");
    await save();

    expect(await upsize().findByText(refused)).toBeInTheDocument();
    const body = await savedBody();
    expect(body.getAll("upsize_max_cap_currency")).toEqual(["THB"]);
    expect(
      upsize().getByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
    expect(mocks.fetchOffers).not.toHaveBeenCalled();
  });

  it("given a USD program whose saved upsize Max cap of 300 was typed in THB > then the saved event reads 300.00 THB, and Edit types a new one in USD, saying to clear both caps first only while the currency guard is on (#5438 slice 3, review round 3, L3; round 4, Low 3)", async () => {
    renderProgram("USD", { upsize_max_cap: 300 }, "THB");

    expect(upsize().getByText("Max cap: 300.00 THB")).toBeInTheDocument();
    await edit();
    expect(
      upsize().getByText(
        `${HELP} USD. Enter the value already reduced by 30% from the affiliate partner cap. The saved caps were typed in THB. Type them again in USD; while the currency guard is on, clear both caps and save first.`,
      ),
    ).toBeInTheDocument();
    expect(
      upsize().getByTestId("offer-upsize-max-cap-currency"),
    ).toHaveTextContent(/^USD$/);
  });
});
