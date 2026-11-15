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
  RemoteOrBlobImage: (props: { alt: string }) => <span>{props.alt}</span>,
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

function offer(id = "offer-1"): Offer {
  return {
    _id: id,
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
    lookup_value: id,
    marketplace_store_offer: false,
    merchant_id: 1,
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

function baseForm(overrides: Partial<OfferRequestForm> = {}): OfferRequestForm {
  return {
    logo_desktop: null,
    logo_mobile: null,
    banner: null,
    logo_circle: null,
    offer_name_display: "Offer offer-1",
    lookup_value: "offer-1",
    disabled: false,
    max_cap: null,
    commission_store: 7,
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
    product_types: [
      {
        name: "Phones",
        pay_in: "cashback",
        commission_info: "2.8",
        description: "Base phone line",
      },
    ],
    // The shop keeps one rate; only the Upsize section goes per-row here.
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

function Harness({
  loadedForm,
  canEdit,
  canEditUpsize,
}: {
  loadedForm: OfferRequestForm;
  canEdit?: boolean;
  canEditUpsize?: boolean;
}) {
  const [currentForm, setCurrentForm] = useState(loadedForm);
  return (
    <FormOffer
      canEdit={canEdit}
      canEditUpsize={canEditUpsize}
      fetchOffers={mocks.fetchOffers}
      openModal={offer()}
      setOpenModal={vi.fn()}
      form={currentForm}
      setForm={setCurrentForm}
      isLoading={false}
      setIsLoading={vi.fn()}
    />
  );
}

describe("FormOffer upsize (#467 #468)", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mocks.fetcher.mockResolvedValue([]);
    mocks.patch.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("#468 > given saved upsize lines > then read-only hides setup and shows added table", () => {
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm({
            upsize_all_product_types: false,
            // A period that has not ended: an ended one shows only its end (#6498).
            upsize_start_date: "2026-07-01",
            upsize_end_date: "2099-07-31",
            upsize_product_types: [
              {
                name: "OPPO Find X9",
                pay_in: "cashback",
                commission_info: "3.5",
              },
            ],
          })}
        />
      </QueryClientProvider>,
    );

    const section = document.getElementById("offer-section-upsize");
    expect(section).toBeTruthy();
    expect(
      within(section!).queryByRole("button", { name: "Launch Upsize Event" }),
    ).toBeNull();
    expect(within(section!).queryByText("Upsize period")).toBeNull();
    expect(within(section!).getByText("Added upsize lines")).toBeTruthy();
    expect(within(section!).getByText("OPPO Find X9")).toBeTruthy();
  });

  it("#467 > given edit + per-product draft > then description switch is off and hides input", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm({
            upsize_all_product_types: false,
            upsize_product_types: [],
          })}
        />
      </QueryClientProvider>,
    );

    const section = document.getElementById("offer-section-upsize")!;
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    await user.click(
      within(section).getByRole("button", { name: "Launch Upsize Event" }),
    );
    // Turn off all-product types to reveal the per-line draft form.
    const allTypesSwitch = within(section).getAllByRole("switch")[0];
    await user.click(allTypesSwitch);

    expect(within(section).getByText("Product description")).toBeTruthy();
    const rewriteSwitch = within(section).getByRole("switch", {
      name: "Rewrite product description",
    });
    expect(rewriteSwitch).toHaveAttribute("aria-checked", "false");
    expect(
      within(section).queryByPlaceholderText(
        "Re-write the description for this promo",
      ),
    ).toBeNull();

    await user.click(rewriteSwitch);
    expect(rewriteSwitch).toHaveAttribute("aria-checked", "true");
    expect(
      within(section).getByPlaceholderText(
        "Re-write the description for this promo",
      ),
    ).toBeTruthy();
  });

  it("#468 > given Edit on saved upsize > then setup controls return", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm({
            upsize_all_product_types: false,
            upsize_start_date: "2026-07-01",
            upsize_product_types: [
              {
                name: "OPPO Find X9",
                pay_in: "cashback",
                commission_info: "3.5",
              },
            ],
          })}
        />
      </QueryClientProvider>,
    );

    const section = document.getElementById("offer-section-upsize")!;
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    expect(
      within(section).getByRole("button", { name: "Launch Upsize Event" }),
    ).toBeTruthy();
    expect(within(section).getByText("Upsize period")).toBeTruthy();
  });
});

describe("FormOffer upsize cash line (#3129)", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mocks.fetcher.mockResolvedValue([]);
    mocks.patch.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  /**
   * The #467 flow: Edit, Launch Upsize Event, turn off all product types, pick
   * Phones and switch the line to Cash. Returns the upsize section.
   */
  async function openPhonesCashLine(user: ReturnType<typeof userEvent.setup>) {
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm({
            upsize_all_product_types: false,
            upsize_product_types: [],
          })}
        />
      </QueryClientProvider>,
    );
    const section = document.getElementById("offer-section-upsize")!;
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    await user.click(
      within(section).getByRole("button", { name: "Launch Upsize Event" }),
    );
    await user.click(within(section).getAllByRole("switch")[0]);
    await user.selectOptions(
      within(section).getByLabelText("Product type name"),
      "Phones",
    );
    await user.click(within(section).getByRole("button", { name: "Cash" }));
    return section;
  }

  /** The saved upsize lines from the last patch. */
  const savedUpsizeLines = () => {
    const body = mocks.patch.mock.calls.at(-1)?.[1] as FormData;
    return JSON.parse(String(body.get("upsize_product_types")));
  };

  it("U1: given a cash upsize line > then the box asks for the member amount after the 30% fee and shows the worked example as its title", async () => {
    const user = userEvent.setup();
    const section = await openPhonesCashLine(user);
    const box = within(section).getByRole("textbox", { name: /for Phones$/ });

    expect(box).toHaveAccessibleName(
      "Member amount (after 30% fee) for Phones",
    );
    expect(box).toHaveAttribute(
      "title",
      "Members see this amount exactly as typed. Enter what the member receives after the 30% fee, cut to 2 decimals (partner USD 9.10 → USD 6.37).",
    );
    expect(
      within(section).getByText(
        "Members see this amount exactly as typed. Enter what the member receives after the 30% fee, cut to 2 decimals (partner USD 9.10 → USD 6.37).",
      ),
    ).toBeTruthy();
  });

  it("U2a: given 6.37 typed into a cash upsize line > then the box shows 6.37 and 6.37 is saved", async () => {
    const user = userEvent.setup();
    const section = await openPhonesCashLine(user);
    const box = within(section).getByRole("textbox", { name: /for Phones$/ });

    await user.type(box, "6.37");
    expect(box).toHaveValue("6.37");
    await user.click(within(section).getByRole("button", { name: "Add" }));
    await user.click(
      within(section).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());

    expect(savedUpsizeLines()[0]).toMatchObject({
      pay_in: "cash",
      amount: 6.37,
    });
  });

  it("U2b: given a cash upsize line whose currency select is never touched > then the saved line is THB", async () => {
    const user = userEvent.setup();
    const section = await openPhonesCashLine(user);
    const box = within(section).getByRole("textbox", { name: /for Phones$/ });

    await user.type(box, "6.37");
    await user.click(within(section).getByRole("button", { name: "Add" }));
    await user.click(
      within(section).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());

    expect(savedUpsizeLines()[0]).toMatchObject({
      pay_in: "cash",
      currency: "THB",
    });
  });

  it("U2c: given a negative amount pasted into a cash upsize line > then no amount is saved", async () => {
    const user = userEvent.setup();
    const section = await openPhonesCashLine(user);
    const box = within(section).getByRole("textbox", { name: /for Phones$/ });

    await user.click(box);
    await user.paste("-5");
    await user.click(within(section).getByRole("button", { name: "Add" }));
    await user.click(
      within(section).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());

    expect(savedUpsizeLines()[0]).toMatchObject({
      pay_in: "cash",
      amount: null,
    });
  });

  // #4939 AC 10, #5176 (review L4 of #5142): at
  // MEMBER_RATE_CEILING_REFUSE_ENABLED `1` the API refuses an upsize line
  // raised above the partner limit; the form shows the API's message.
  it("U4: given an upsize line the API refuses with 409 MEMBER_RATE_ABOVE_PARTNER > then the API's message is shown and the edit stays open", async () => {
    const refused =
      "Upsize Phones 4.9% is above what the partner pays after our 30% fee. Set it to at most 2.94%.";
    // The axios client rejects with the response (`client.ts` interceptor).
    mocks.patch.mockRejectedValue({
      status: 409,
      data: {
        statusCode: 409,
        code: "MEMBER_RATE_ABOVE_PARTNER",
        message: refused,
      },
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm({
            upsize_all_product_types: false,
            upsize_start_date: "2026-07-01",
            upsize_product_types: [
              {
                name: "Phones",
                pay_in: "cashback",
                commission_info: "2.94",
              },
            ],
          })}
        />
      </QueryClientProvider>,
    );

    const section = document.getElementById("offer-section-upsize")!;
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    await user.click(within(section).getByRole("button", { name: "Action" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    // A raw 7% at the 30% fee is 4.9% for members, above the API's limit.
    const raw = within(section).getByRole("textbox", {
      name: "Raw % for Phones",
    });
    await user.clear(raw);
    await user.type(raw, "7");
    await user.click(within(section).getByRole("button", { name: "Update" }));
    await user.click(
      within(section).getByRole("button", { name: "Save changes" }),
    );

    expect(await within(section).findByText(refused)).toBeTruthy();
    // #6498: the upsize saves through the upsize-only save.
    expect(mocks.patch).toHaveBeenCalledWith(
      "/admin/offer/offer-1/upsize",
      expect.any(FormData),
      expect.any(Object),
    );
    expect(savedUpsizeLines()[0]).toMatchObject({
      name: "Phones",
      commission_info: "4.9",
    });
    // Still editing: the save controls are there and nothing was reset.
    expect(
      within(section).getByRole("button", { name: "Save changes" }),
    ).toBeTruthy();
    expect(mocks.fetchOffers).not.toHaveBeenCalled();
  });

  it("U3: given a saved cash upsize line at 6.37 with no currency > then Edit shows 6.37, and Update and Save keep 6.37 in THB", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm({
            upsize_all_product_types: false,
            upsize_start_date: "2026-07-01",
            upsize_product_types: [
              {
                name: "Phones",
                pay_in: "cash",
                commission_info: "",
                amount: 6.37,
                currency: "",
              },
            ],
          })}
        />
      </QueryClientProvider>,
    );

    const section = document.getElementById("offer-section-upsize")!;
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    await user.click(within(section).getByRole("button", { name: "Action" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));

    const box = within(section).getByRole("textbox", { name: /for Phones$/ });
    expect(box).toHaveValue("6.37");
    await user.click(within(section).getByRole("button", { name: "Update" }));
    await user.click(
      within(section).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());

    expect(savedUpsizeLines()[0]).toMatchObject({
      pay_in: "cash",
      amount: 6.37,
      currency: "THB",
    });
  });
});

describe("FormOffer upsize schedule (#6498)", () => {
  let queryClient: QueryClient;
  const ENDED_1_TO_14_NOV = {
    upsize_all_product_types: false,
    upsize_start_date: "2026-11-01",
    upsize_end_date: "2026-11-14",
    upsize_product_types: [
      {
        name: "Hotel (only for China)",
        pay_in: "cashback" as const,
        commission_info: "4.9",
      },
    ],
  };

  function renderForm(overrides: Partial<OfferRequestForm>) {
    render(
      <QueryClientProvider client={queryClient}>
        <Harness loadedForm={baseForm(overrides)} />
      </QueryClientProvider>,
    );
    return document.getElementById("offer-section-upsize")!;
  }

  beforeEach(() => {
    // Only the clock is faked: "today" is 15 Nov 2026, the owner's report day.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 15, 10, 0));
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mocks.fetcher.mockResolvedValue([]);
    mocks.patch.mockResolvedValue({ data: {} });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("S1: given an upsize that ended on 14 Nov > then on 15 Nov it shows as ended and its old lines are hidden", () => {
    const section = renderForm(ENDED_1_TO_14_NOV);
    expect(within(section).getByText(/Ended on 14\/11\/2026/)).toBeTruthy();
    expect(within(section).queryByText("Hotel (only for China)")).toBeNull();
  });

  it("S2: given an ended upsize > then Remove upsize clears every upsize field", async () => {
    const user = userEvent.setup();
    const section = renderForm(ENDED_1_TO_14_NOV);
    await user.click(
      within(section).getByRole("button", { name: "Remove upsize" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const body = mocks.patch.mock.calls[0][1] as FormData;
    expect(body.get("upsize_start_date")).toBe("");
    expect(body.get("upsize_end_date")).toBe("");
    expect(body.get("upsize_special_commission")).toBe("");
    expect(body.get("upsize_max_cap")).toBe("");
    expect(body.get("upsize_product_types")).toBe("[]");
    await waitFor(() =>
      expect(within(section).queryByText(/Ended on/)).toBeNull(),
    );
  });

  it("S7: given the server refuses Remove upsize > then the error shows and the upsize stays as ended", async () => {
    mocks.patch.mockRejectedValueOnce({ response: { status: 500, data: {} } });
    const user = userEvent.setup();
    const section = renderForm(ENDED_1_TO_14_NOV);
    await user.click(
      within(section).getByRole("button", { name: "Remove upsize" }),
    );
    expect(
      await within(section).findByText(
        "Could not remove the upsize. Please try again.",
      ),
    ).toBeTruthy();
    expect(within(section).getByText(/Ended on 14\/11\/2026/)).toBeTruthy();
  });

  it("S8: given a brand manager who is not a Super Admin > then only the upsize box offers Edit, and it saves through the upsize-only save", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm(ENDED_1_TO_14_NOV)}
          canEdit={false}
          canEditUpsize
        />
      </QueryClientProvider>,
    );
    const section = document.getElementById("offer-section-upsize")!;
    const brand = document.getElementById("offer-section-brand")!;
    expect(within(section).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(within(brand).queryByRole("button", { name: "Edit" })).toBeNull();

    await user.click(
      within(section).getByRole("button", { name: "Remove upsize" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(mocks.patch.mock.calls[0][0]).toBe("/admin/offer/offer-1/upsize");
  });

  it("S9: given an admin who cannot manage brands > then the upsize box offers no Edit or Remove", () => {
    render(
      <QueryClientProvider client={queryClient}>
        <Harness
          loadedForm={baseForm(ENDED_1_TO_14_NOV)}
          canEdit={false}
          canEditUpsize={false}
        />
      </QueryClientProvider>,
    );
    const section = document.getElementById("offer-section-upsize")!;
    expect(within(section).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      within(section).queryByRole("button", { name: "Remove upsize" }),
    ).toBeNull();
  });

  it("S3: given an upsize still running > then it shows no ended note and no Remove button", () => {
    const section = renderForm({
      ...ENDED_1_TO_14_NOV,
      upsize_end_date: "2026-11-30",
    });
    expect(within(section).queryByText(/Ended on/)).toBeNull();
    expect(
      within(section).queryByRole("button", { name: "Remove upsize" }),
    ).toBeNull();
    expect(within(section).getByText("Hotel (only for China)")).toBeTruthy();
  });

  it("S5: given Edit on an ended upsize > then its old dates are cleared to pick a new period", async () => {
    const user = userEvent.setup();
    const section = renderForm(ENDED_1_TO_14_NOV);
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    expect(within(section).getByLabelText("Start Date")).toHaveValue("");
    expect(within(section).getByLabelText("End Date")).toHaveValue("");
  });

  it("S6: given Edit then Cancel on an ended upsize > then nothing is saved and it shows as ended again", async () => {
    const user = userEvent.setup();
    const section = renderForm(ENDED_1_TO_14_NOV);
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    // The section's own Cancel is the first one (the line editor has another).
    await user.click(
      within(section).getAllByRole("button", { name: "Cancel" })[0],
    );
    expect(within(section).getByText(/Ended on 14\/11\/2026/)).toBeTruthy();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("S4: given an ended 1–14 Nov upsize > then the start can move to 20 Nov and the old end is cleared", async () => {
    const user = userEvent.setup();
    const section = renderForm(ENDED_1_TO_14_NOV);
    await user.click(within(section).getByRole("button", { name: "Edit" }));
    const start = within(section).getByLabelText("Start Date");
    await user.clear(start);
    await user.type(start, "2026-11-20");
    await user.tab();
    await user.click(
      within(section).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const body = mocks.patch.mock.calls[0][1] as FormData;
    expect(body.get("upsize_start_date")).toBe("2026-11-20");
    expect(body.get("upsize_end_date")).toBe("");
  });
});
