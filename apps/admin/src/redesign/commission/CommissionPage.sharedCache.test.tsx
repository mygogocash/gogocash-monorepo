// @vitest-environment happy-dom
/**
 * One brands list, two screens (#5477). The classic brand form and the
 * redesign Commission page cache `GET /admin/commission-management/brands` for
 * a partner under one key, and both must keep the whole `{ data: rows }` body
 * there: the page once kept the rows array, which crashed it after a brand
 * page and cost the brand page its saved app link. Both screens run here on
 * the app's own query client, one after the other, and only the HTTP client is
 * mocked, so each screen fills the cache exactly as it does in the browser.
 */
import { useState, type ComponentProps, type ReactElement } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import FormOffer from "@/components/offer/FormOffer";
import { offerToEditForm } from "@/lib/offerEditForm";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { Offer } from "@/types/api";

import CommissionPage from "./CommissionPage";

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  fetcher: vi.fn(),
  getFee: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { get: http.get, post: http.post, patch: http.patch },
  fetcher: http.fetcher,
}));
vi.mock("@/lib/api", () => ({
  apiClient: { getFee: http.getFee },
  default: { getFee: http.getFee },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => permission === "brands:manage",
  }),
}));
vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => ({ feePercent: 30, isFallback: true }),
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
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

/** The app link saved for the program, with the store the partner uses. */
const SAVED_LINK =
  "https://gogocash.app/open/offer/shopee-th?bestRate=5&store=shopee_saved";

/** A new app link the admin saves on the redesign page. */
const NEW_LINK =
  "https://gogocash.app/open/offer/shopee-th?bestRate=6&store=shopee_saved";

/** Shopee TH on Involve Asia, as the brands endpoint lists it. */
const ROW = {
  id: "o1",
  name: "Shopee TH",
  merchantId: 101,
  currency: "THB",
  partnerRates: ["5%"],
  adminCommission: 3.5,
  maxCap: 500,
  partnerMaxCap: 1000,
  trackingLink: "https://partner.example/track",
  appDeeplink: SAVED_LINK,
  affiliateNetworkId: "involve_asia",
  affiliateNetworkName: "Involve Asia",
};

/** The same program as the classic brand form opens it. */
const OFFER = {
  _id: "o1",
  offer_id: 101,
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
  lookup_value: "shopee-th",
  marketplace_store_offer: false,
  merchant_id: 101,
  merchant_domains: ["shopee.co.th"],
  offer_name: "Shopee TH",
  payment_terms: 0,
  preview_url: "",
  special_commissions: [],
  tracking_link: "https://partner.example/track",
  tracking_type: "",
  validation_terms: 30,
  logo_desktop: "",
  logo_mobile: "",
  banner: "",
  logo_circle: "",
  disabled: false,
  offer_name_display: "Shopee TH",
  commission_store: 3.5,
  max_cap: null,
  banner_mobile: "",
  extra_store: false,
  // An Involve Asia import: the form reads the brands list of the partner the
  // redesign page picks first.
  source: "involve",
} satisfies Offer;

const BRANDS_PATH = "/admin/commission-management/brands";

/** The API, answered by path: one partner with one program. */
function answer(path: string, config?: { params?: { networkId?: string } }) {
  if (path === "/admin/commission-management/networks") {
    return Promise.resolve({
      data: {
        data: [
          {
            id: "involve_asia",
            name: "Involve Asia",
            connected: true,
            shortDescription: "Offers",
          },
        ],
      },
    });
  }
  if (path === BRANDS_PATH) {
    const networkId = config?.params?.networkId;
    return Promise.resolve({
      data: { data: networkId === "involve_asia" ? [ROW] : [] },
    });
  }
  if (path === "/admin/affiliate/catalog-coverage") {
    return Promise.resolve({ data: { sources: [] } });
  }
  return Promise.resolve({ data: { data: [] } });
}

const noop = () => {};

/** The classic brand form for one program, in its read-only summary. */
function ClassicBrandForm() {
  const [form, setForm] = useState(() => offerToEditForm(OFFER));
  return (
    <FormOffer
      fetchOffers={noop}
      openModal={OFFER}
      setOpenModal={noop}
      form={form}
      setForm={setForm}
      isLoading={false}
      setIsLoading={noop}
    />
  );
}

function renderOn(client: QueryClient, ui: ReactElement) {
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

function trackingSection(): HTMLElement {
  const element = document.getElementById("offer-section-tracking");
  if (!element) throw new Error("Expected the tracking section to render");
  return element;
}

function advertiserOptions(): string[] {
  const list = document.getElementById("offer-deeplink-advertiser-options");
  return Array.from(list?.querySelectorAll("option") ?? []).map(
    (option) => (option as HTMLOptionElement).value,
  );
}

beforeEach(() => {
  http.get.mockReset().mockImplementation(answer);
  http.post.mockReset().mockResolvedValue({ data: {} });
  http.patch.mockReset().mockResolvedValue({ data: {} });
  http.fetcher
    .mockReset()
    .mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
  http.getFee.mockReset().mockResolvedValue([{ system: 30 }]);
});

afterEach(() => {
  cleanup();
});

describe("the classic brand form and the redesign Commission page share one cache (#5477)", () => {
  it("after the classic brand form, the redesign page lists the partner's programs and does not crash", async () => {
    const client = makeTestQueryClient();
    const brandForm = renderOn(client, <ClassicBrandForm />);
    // The form read its own body: the saved app link is drawn.
    expect(await within(trackingSection()).findByText(SAVED_LINK)).toBeTruthy();
    brandForm.unmount();

    renderOn(client, <CommissionPage />);
    expect(
      await screen.findByRole("option", { name: "Shopee TH" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Program")).toHaveDisplayValue("Shopee TH");
    expect(screen.getByLabelText("App link")).toHaveValue(SAVED_LINK);
    expect(screen.getByText("Partner rate")).toBeTruthy();
  });

  it("after the redesign page, the classic brand form still shows the saved app link and the store taken from the brand links", async () => {
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    const page = renderOn(client, <CommissionPage />);
    await screen.findByRole("option", { name: "Shopee TH" });
    await waitFor(() =>
      expect(screen.getByLabelText("App link")).toHaveValue(SAVED_LINK),
    );
    page.unmount();

    renderOn(client, <ClassicBrandForm />);
    const tracking = within(trackingSection());
    // The saved app link, not the partner preview link.
    expect(await tracking.findByText(SAVED_LINK)).toBeTruthy();
    await user.click(tracking.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(advertiserOptions()).toContain("shopee_saved"));
  });

  it("a link saved on the redesign page is the one the classic brand form shows when the admin goes back to it", async () => {
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    // The server keeps the link Save link sends.
    let kept = SAVED_LINK;
    http.get.mockImplementation((path: string, config) =>
      path === BRANDS_PATH
        ? Promise.resolve({ data: { data: [{ ...ROW, appDeeplink: kept }] } })
        : answer(path, config),
    );
    http.patch.mockImplementation(
      (_path: string, body: { deeplink: string }) => {
        kept = body.deeplink;
        return Promise.resolve({ data: { success: true } });
      },
    );

    const brandForm = renderOn(client, <ClassicBrandForm />);
    await within(trackingSection()).findByText(SAVED_LINK);
    brandForm.unmount();

    const page = renderOn(client, <CommissionPage />);
    const appLink = await screen.findByLabelText("App link");
    await waitFor(() => expect(appLink).toHaveValue(SAVED_LINK));
    await user.clear(appLink);
    await user.type(appLink, NEW_LINK);
    await user.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByLabelText("App link")).toHaveValue(NEW_LINK),
    );
    page.unmount();

    renderOn(client, <ClassicBrandForm />);
    expect(await within(trackingSection()).findByText(NEW_LINK)).toBeTruthy();
  });

  it("a link saved on the redesign page shows on the classic brand form also when the reload after the save failed", async () => {
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    // The save goes through; every brands read after it fails.
    let saved = false;
    http.get.mockImplementation((path: string, config) =>
      path === BRANDS_PATH && saved
        ? Promise.reject(new Error("The brands list timed out"))
        : answer(path, config),
    );
    http.patch.mockImplementation(() => {
      saved = true;
      return Promise.resolve({ data: { success: true } });
    });

    const page = renderOn(client, <CommissionPage />);
    const appLink = await screen.findByLabelText("App link");
    await waitFor(() => expect(appLink).toHaveValue(SAVED_LINK));
    await user.clear(appLink);
    await user.type(appLink, NEW_LINK);
    await user.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved")).toBeTruthy();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Could not load programs")).toBeTruthy();
    expect(screen.getByLabelText("App link")).toHaveValue(NEW_LINK);
    page.unmount();

    // The cache keeps the saved link in the shape the brand form reads.
    renderOn(client, <ClassicBrandForm />);
    expect(await within(trackingSection()).findByText(NEW_LINK)).toBeTruthy();
  });
});
