// @vitest-environment happy-dom
/**
 * Characterization of every request FormOffer's section saves send.
 *
 * FormOffer has no create endpoint of its own (new brands are created in
 * CreateBrandForm); its "create" path is the first save of a brand that was
 * synced from a partner feed and has never been named. The "edit" path is an
 * existing, named brand whose every section is edited and saved in turn.
 *
 * Each request is serialized (method, path, FormData entries in order, axios
 * config) and pinned in a snapshot, so a refactor that changes a single field,
 * its order, its encoding or the request config fails here.
 */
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

import type { Offer, OfferRequestForm } from "@/types/api";
import FormOffer from "./FormOffer";
import { offerToEditForm } from "@/lib/offerEditForm";

type LoggedRequest = {
  method: "patch" | "post";
  path: string;
  body: unknown;
  config: unknown;
};

const mocks = vi.hoisted(() => ({
  log: [] as LoggedRequest[],
  fetcher: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  fetchOffers: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { get: mocks.get, patch: mocks.patch, post: mocks.post },
  fetcher: mocks.fetcher,
}));

vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => ({ feePercent: 30, isFallback: false }),
}));

vi.mock("@/hooks/useObjectUrl", () => ({
  useObjectUrl: () => null,
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: (props: { alt: string }) => <span>{props.alt}</span>,
}));

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

function serializeBody(body: unknown): unknown {
  if (!(body instanceof FormData)) return body;
  return [...body.entries()].map(([key, value]) =>
    value instanceof File
      ? [key, { file: value.name, type: value.type, size: value.size }]
      : [key, value],
  );
}

function baseOffer(overrides: Partial<Offer> = {}): Offer {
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
    offer_name: "Offer One",
    payment_terms: 60,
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
    offer_name_display: "Offer One",
    commission_store: 7,
    max_cap: null,
    banner_mobile: "",
    extra_store: false,
    ...overrides,
  };
}

function Harness({ loadedOffer }: { loadedOffer: Offer }) {
  const [form, setForm] = useState<OfferRequestForm>(() =>
    offerToEditForm(loadedOffer),
  );
  const [openModal, setOpenModal] = useState<boolean | Offer>(loadedOffer);
  return (
    <FormOffer
      fetchOffers={mocks.fetchOffers}
      openModal={openModal}
      setOpenModal={setOpenModal}
      form={form}
      setForm={setForm}
      isLoading={false}
      setIsLoading={vi.fn()}
    />
  );
}

function renderForm(loadedOffer: Offer) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness loadedOffer={loadedOffer} />
    </QueryClientProvider>,
  );
}

function section(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Expected #${id} to render`);
  return element;
}

function input(root: HTMLElement, name: string): HTMLInputElement {
  const element = root.querySelector(`[name="${name}"]`);
  if (!(element instanceof HTMLInputElement)) {
    throw new Error(`Expected an input named ${name}`);
  }
  return element;
}

async function saveAndWait(
  root: HTMLElement,
  label: string,
  expectedRequests: number,
) {
  await userEvent.click(within(root).getByRole("button", { name: label }));
  await waitFor(() => expect(mocks.log).toHaveLength(expectedRequests));
  // Let the post-save state updates settle before the next section edits.
  await waitFor(() =>
    expect(within(root).queryByRole("button", { name: /Saving/ })).toBeNull(),
  );
}

describe("FormOffer section save payloads (characterization)", () => {
  beforeEach(() => {
    mocks.log.length = 0;
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockImplementation(async (path, body, config) => {
      mocks.log.push({
        method: "patch",
        path,
        body: serializeBody(body),
        config: config ?? null,
      });
      return { data: {} };
    });
    mocks.post.mockReset().mockImplementation(async (path, body, config) => {
      mocks.log.push({
        method: "post",
        path,
        body: serializeBody(body),
        config: config ?? null,
      });
      return { data: { bestRatePercent: 10 } };
    });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("first save of an unnamed synced draft (create path)", async () => {
    const draft = baseOffer({
      offer_name: undefined,
      offer_name_display: undefined,
      disabled: true,
      commission_store: null,
      commissions: [],
      merchant_domains: [],
      validation_terms: 0,
      payment_terms: 0,
      ...({ partner_display_name: "Big C (TH)" } as Partial<Offer>),
    } as Partial<Offer>);
    renderForm(draft);
    const user = userEvent.setup();

    const brand = section("offer-section-brand");
    await user.click(within(brand).getByRole("button", { name: "Edit" }));
    fireEvent.change(input(brand, "offer_name_display"), {
      target: { value: "Big C" },
    });
    await saveAndWait(brand, "Save changes", 1);

    // Opening Cashback on an auto offer with no rate fetches the partner rate.
    const cashback = section("offer-section-cashback");
    await user.click(within(cashback).getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(mocks.log).toHaveLength(2));
    await waitFor(() =>
      expect(input(cashback, "commission_raw")).toHaveValue("10"),
    );
    await saveAndWait(cashback, "Save changes", 3);

    const tracking = section("offer-section-tracking");
    await user.click(within(tracking).getByRole("button", { name: "Edit" }));
    fireEvent.change(input(tracking, "offer_affiliate_tracking_url"), {
      target: { value: "https://invol.co/aff_m?offer_id=1" },
    });
    await saveAndWait(tracking, "Save changes", 4);

    const policy = section("offer-section-policy");
    await user.click(within(policy).getByRole("button", { name: "Edit" }));
    await saveAndWait(policy, "Save changes", 5);

    expect(mocks.log).toMatchInlineSnapshot(`
      [
        {
          "body": [
            [
              "lookup_value",
              "offer-1",
            ],
            [
              "disabled",
              "true",
            ],
            [
              "offer_name_display",
              "Big C",
            ],
            [
              "extra_store",
              "false",
            ],
            [
              "is_platform",
              "false",
            ],
            [
              "offer_display_tags",
              "{"brand_category_enabled":false,"brand_category_label":"","extra_cashback_tag":false,"grab_coupon_tag":false,"expire_in_days_enabled":false,"expire_in_days":null}",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": {
            "affiliateNetworkId": "optimise",
            "offerId": "offer-1",
          },
          "config": null,
          "method": "post",
          "path": "/admin/commission-management/fetch-best",
        },
        {
          "body": [
            [
              "commission_store",
              "7",
            ],
            [
              "max_cap",
              "",
            ],
            [
              "all_product_types",
              "true",
            ],
            [
              "product_types",
              "[]",
            ],
            [
              "competitor_rates",
              "[]",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "affiliate_network_id",
              "optimise",
            ],
            [
              "deeplink_store_id",
              "global",
            ],
            [
              "tracking_link",
              "https://invol.co/aff_m?offer_id=1",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "policy_category_id",
              "",
            ],
            [
              "custom_terms",
              "",
            ],
            [
              "note_to_user",
              "",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
      ]
    `);
  });

  it("every section save of an existing brand (edit path)", async () => {
    renderForm(baseOffer());
    const user = userEvent.setup();

    // Brand info
    const brand = section("offer-section-brand");
    await user.click(within(brand).getByRole("button", { name: "Edit" }));
    fireEvent.change(input(brand, "offer_name_display"), {
      target: { value: "Offer One Renamed" },
    });
    await saveAndWait(brand, "Save changes", 1);

    // Cashback: switch Max cap on and set an amount
    const cashback = section("offer-section-cashback");
    await user.click(within(cashback).getByRole("button", { name: "Edit" }));
    await user.click(within(cashback).getByRole("switch", { name: "Max cap" }));
    await user.type(
      within(cashback).getByRole("textbox", { name: "Max cap amount" }),
      "25",
    );
    await saveAndWait(cashback, "Save changes", 2);

    // Upsize: launch with a raw partner rate and a cap
    const upsize = section("offer-section-upsize");
    await user.click(within(upsize).getByRole("button", { name: "Edit" }));
    await user.click(
      within(upsize).getByRole("button", { name: "Launch Upsize Event" }),
    );
    fireEvent.change(input(upsize, "upsize_commission_raw"), {
      target: { value: "10" },
    });
    fireEvent.change(input(upsize, "upsize_max_cap"), {
      target: { value: "100" },
    });
    await saveAndWait(upsize, "Save changes", 3);

    // Logos & media: replace both images
    const media = section("offer-section-media");
    await user.click(within(media).getByRole("button", { name: "Edit" }));
    await user.upload(
      input(media, "logo_desktop"),
      new File(["logo"], "logo.png", { type: "image/png" }),
    );
    await user.upload(
      input(media, "banner"),
      new File(["banner-bytes"], "banner.jpg", { type: "image/jpeg" }),
    );
    await saveAndWait(media, "Save", 4);

    // Partner & tracking link: new URL and reviewed merchant domains
    const tracking = section("offer-section-tracking");
    await user.click(within(tracking).getByRole("button", { name: "Edit" }));
    fireEvent.change(input(tracking, "offer_affiliate_tracking_url"), {
      target: { value: "https://invol.co/aff_m?offer_id=2" },
    });
    fireEvent.change(input(tracking, "offer_merchant_domains"), {
      target: { value: "merchant.example, shop.merchant.example" },
    });
    await saveAndWait(tracking, "Save changes", 5);

    // Cashback tracking period: pin both windows manually
    const windows = section("offer-section-tracking-period");
    await user.click(within(windows).getByRole("button", { name: "Edit" }));
    await user.click(
      within(windows).getByRole("radio", {
        name: "Manual — set both for this brand",
      }),
    );
    const trackingDays = within(windows).getByLabelText(
      "Tracking window (days)",
    );
    await user.clear(trackingDays);
    await user.type(trackingDays, "14");
    await saveAndWait(windows, "Save changes", 6);

    // Terms & Conditions: custom writing
    const policy = section("offer-section-policy");
    await user.click(within(policy).getByRole("button", { name: "Edit" }));
    await user.click(
      within(policy).getByRole("button", { name: "Custom Writing" }),
    );
    const terms = policy.querySelector("textarea");
    if (!(terms instanceof HTMLTextAreaElement)) {
      throw new Error("Expected the custom terms textarea");
    }
    fireEvent.change(terms, { target: { value: "Custom brand terms." } });
    await saveAndWait(policy, "Save changes", 7);

    expect(mocks.log).toMatchInlineSnapshot(`
      [
        {
          "body": [
            [
              "lookup_value",
              "offer-1",
            ],
            [
              "disabled",
              "false",
            ],
            [
              "offer_name_display",
              "Offer One Renamed",
            ],
            [
              "extra_store",
              "false",
            ],
            [
              "is_platform",
              "false",
            ],
            [
              "offer_display_tags",
              "{"brand_category_enabled":false,"brand_category_label":"","extra_cashback_tag":false,"grab_coupon_tag":false,"expire_in_days_enabled":false,"expire_in_days":null}",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "commission_store",
              "7",
            ],
            [
              "max_cap",
              "25",
            ],
            [
              "all_product_types",
              "true",
            ],
            [
              "product_types",
              "[]",
            ],
            [
              "competitor_rates",
              "[]",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "upsize_start_date",
              "",
            ],
            [
              "upsize_end_date",
              "",
            ],
            [
              "upsize_start_time",
              "",
            ],
            [
              "upsize_end_time",
              "",
            ],
            [
              "upsize_all_product_types",
              "true",
            ],
            [
              "upsize_special_commission",
              "7",
            ],
            [
              "upsize_max_cap",
              "100",
            ],
            [
              "upsize_product_types",
              "[]",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "logo_desktop",
              {
                "file": "logo.png",
                "size": 4,
                "type": "image/png",
              },
            ],
            [
              "banner",
              {
                "file": "banner.jpg",
                "size": 12,
                "type": "image/jpeg",
              },
            ],
          ],
          "config": {
            "headers": {},
            "timeout": 120000,
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "affiliate_network_id",
              "optimise",
            ],
            [
              "deeplink_store_id",
              "global",
            ],
            [
              "tracking_link",
              "https://invol.co/aff_m?offer_id=2",
            ],
            [
              "merchant_domains",
              "merchant.example, shop.merchant.example",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "tracking_period_mode",
              "manual",
            ],
            [
              "tracking_mode",
              "manual",
            ],
            [
              "confirm_mode",
              "manual",
            ],
            [
              "tracking_days",
              "14",
            ],
            [
              "confirm_days",
              "60",
            ],
            [
              "flow_type",
              "three_step",
            ],
            [
              "tracking_subtitle",
              "",
            ],
            [
              "confirm_subtitle",
              "",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
        {
          "body": [
            [
              "policy_category_id",
              "custom",
            ],
            [
              "custom_terms",
              "Custom brand terms.",
            ],
            [
              "note_to_user",
              "",
            ],
          ],
          "config": {
            "headers": {
              "Content-Type": "multipart/form-data",
            },
          },
          "method": "patch",
          "path": "/admin/update-offer/offer-1",
        },
      ]
    `);
  });
});
