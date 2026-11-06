// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  getBrandPage: vi.fn(),
  uploadBrandMedia: vi.fn(),
  uploadOfferMedia: vi.fn(),
  formProps: [] as Array<Record<string, unknown>>,
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | string[],
  apiRole: "superadmin" as string | undefined,
  brandsManage: true,
}));

vi.mock("@/lib/axios/client", () => ({ fetcher: mocks.fetcher }));
vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: mocks.getBrandPage,
    uploadBrandMedia: mocks.uploadBrandMedia,
    uploadOfferMedia: mocks.uploadOfferMedia,
  },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: mocks.countrySet,
    isHq: mocks.countrySet === "all",
    apiRole: mocks.apiRole,
    can: (permission: string) =>
      permission === "brands:manage" && mocks.brandsManage,
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => mocks.searchParams,
}));
vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: () => null,
}));
vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));
vi.mock("@/components/offer/OffersManagementTabs", () => ({
  default: () => <nav aria-label="Brands management sections" />,
}));
vi.mock("@/components/offer/FormOffer", () => ({
  default: (props: Record<string, unknown>) => {
    mocks.formProps.push(props);
    return <div data-testid="form-offer" />;
  },
}));
vi.mock("@/components/offer/OfferTermsHistoryCard", () => ({
  default: (props: {
    offerId: string;
    maxCap: number | null;
    memberRate: number | null;
  }) => (
    <div data-testid="offer-terms-history">
      {`${props.offerId}|${String(props.maxCap)}|${String(props.memberRate)}|${Object.keys(props).sort().join(",")}`}
    </div>
  ),
}));

import BrandDetailRouteClient from "./BrandDetailRouteClient";

const PROGRAMME = {
  _id: "o-cps",
  offer_name: "Shopee TH - CPS",
  offer_name_display: "Shopee",
  source: "involve",
  disabled: false,
  countries: "Thailand",
  countries_iso: ["TH"],
  brand_id: "b-shopee",
};

const PAGE = {
  brand: { _id: "b-shopee", name: "Shopee" },
  view: "TH",
  tabs: [
    { code: "ALL", count: 2 },
    { code: "TH", count: 2 },
  ],
  countries: ["TH"],
  link_total: 2,
  countries_without_main: [],
  media: { logo: "", cover: "", logo_is_brand: false, cover_is_brand: false },
  info: {
    name: "Shopee",
    category: "Marketplace",
    offer_display_tags: {},
    top_brands: true,
    platform: true,
  },
  programmes: [
    {
      offer_id: "o-cps",
      name: "Shopee TH - CPS",
      partner: "Involve Asia",
      source: "involve",
      state: "live",
      highest_rate: 0.29,
      total_approval_days: 105,
      approval_is_default: false,
      is_main: true,
      is_worldwide: false,
      countries: ["TH"],
      main_in: ["TH"],
    },
  ],
  main_link: {
    offer_id: "o-cps",
    set_by: "ops@gogocash.co",
    set_at: "2026-09-27T03:00:00.000Z",
    picked_on: "country",
  },
  customer_rate: 0.29,
};

function renderRoute() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <BrandDetailRouteClient offerId="o-cps" />
    </QueryClientProvider>,
  );
}

describe("BrandDetailRouteClient > programme of a brand", () => {
  beforeEach(() => {
    mocks.formProps.length = 0;
    mocks.fetcher.mockReset();
    mocks.getBrandPage.mockReset().mockResolvedValue(PAGE);
    mocks.searchParams = new URLSearchParams();
    mocks.countrySet = "all";
    mocks.apiRole = "superadmin";
    mocks.brandsManage = true;
  });

  afterEach(() => cleanup());

  it("given a programme of a brand with several links > then the page says which brand it belongs to, and links back", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    renderRoute();

    expect(await screen.findByRole("link", { name: "Shopee" })).toHaveAttribute(
      "href",
      "/brands/brand/b-shopee/TH",
    );
    expect(mocks.getBrandPage).toHaveBeenCalledWith("b-shopee", "TH");
    expect(
      screen.getByRole("link", { name: /Back to Shopee/ }),
    ).toHaveAttribute("href", "/brands/brand/b-shopee/TH");
  });

  it("given a programme of a brand with several links > then it is laid out like the brand page: tabs on top, the form without its own frame", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    renderRoute();

    await screen.findByRole("link", { name: /Back to Shopee/ });
    expect(
      screen.getByRole("navigation", { name: "Brands management sections" }),
    ).toBeInTheDocument();
    expect(mocks.formProps.at(-1)?.pageLayout).toBe(true);
  });

  it("given an Involve link > then there is no tracking liveness box; the system checks links by itself", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    renderRoute();

    await screen.findByRole("link", { name: /Back to Shopee/ });
    expect(screen.queryByText("Tracking liveness")).toBeNull();
    expect(screen.queryByRole("button", { name: "Probe" })).toBeNull();
  });

  it("given a programme of a brand with several links > then no extra note box repeats what the header already says", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    renderRoute();

    await screen.findByRole("link", { name: /Back to Shopee/ });
    expect(screen.queryByText(/On the Shopee page/)).toBeNull();
    expect(screen.queryByText(/next round/)).toBeNull();
  });

  it("given it is the main link > then that is marked for its country, with who chose it", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    renderRoute();

    expect(await screen.findByText("Main link · TH")).toBeInTheDocument();
    expect(screen.getByText(/chosen by ops@gogocash.co/)).toBeInTheDocument();
  });

  it("given a brand with several links > then the programme form hides the brand-level fields", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    renderRoute();

    await waitFor(() =>
      expect(mocks.formProps.at(-1)?.brandContext).toEqual({
        brandName: "Shopee",
        country: "TH",
        href: "/brands/brand/b-shopee/TH",
      }),
    );
  });

  it("given the programme was opened from the SG tab > then it shows the brand as seen from SG", async () => {
    mocks.fetcher.mockResolvedValue({
      ...PROGRAMME,
      countries_iso: ["TH", "SG"],
    });
    mocks.searchParams = new URLSearchParams("country=SG");
    renderRoute();

    await waitFor(() =>
      expect(mocks.getBrandPage).toHaveBeenCalledWith("b-shopee", "SG"),
    );
  });

  it("given an admin who only covers Singapore and a worldwide link > then the brand is asked for Singapore, not All", async () => {
    mocks.fetcher.mockResolvedValue({
      ...PROGRAMME,
      is_global: true,
      countries_iso: ["INTERNATIONAL"],
    });
    mocks.countrySet = ["SG"];
    renderRoute();

    await waitFor(() =>
      expect(mocks.getBrandPage).toHaveBeenCalledWith("b-shopee", "SG"),
    );
  });

  it("given the brand is still loading > then the programme form waits, so brand-level sections never flash", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    mocks.getBrandPage.mockReturnValue(new Promise(() => {}));
    renderRoute();

    await waitFor(() => expect(mocks.getBrandPage).toHaveBeenCalled());
    expect(mocks.formProps).toHaveLength(0);
  });

  it("given a brand with only one link > then it is today's page with the cover and logo on top", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    mocks.getBrandPage.mockResolvedValue({ ...PAGE, link_total: 1 });
    renderRoute();

    expect(await screen.findByText(/One tracking link/)).toBeInTheDocument();
    expect(screen.queryByText(/On the Shopee page/)).toBeNull();
    expect(mocks.formProps.at(-1)?.brandContext).toBeUndefined();
  });

  it("given a brand with only one link > then the page is laid out like a brand page: tabs on top, the form without its own frame", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    mocks.getBrandPage.mockResolvedValue({ ...PAGE, link_total: 1 });
    renderRoute();

    await screen.findByText(/One tracking link/);
    expect(
      screen.getByRole("navigation", { name: "Brands management sections" }),
    ).toBeInTheDocument();
    expect(mocks.formProps.at(-1)?.pageLayout).toBe(true);
  });

  it("given a link that is not in a brand > then it is today's page with the cover and logo on top", async () => {
    mocks.fetcher.mockResolvedValue({ ...PROGRAMME, brand_id: null });
    renderRoute();

    expect(await screen.findByText(/One tracking link/)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Shopee · Thailand" }),
    ).toBeInTheDocument();
    expect(mocks.getBrandPage).not.toHaveBeenCalled();
    expect(mocks.formProps.at(-1)?.brandContext).toBeUndefined();
  });

  it("given a link that is not in a brand > then Edit on the header saves the logo and cover to that link", async () => {
    mocks.fetcher.mockResolvedValue({ ...PROGRAMME, brand_id: null });
    mocks.uploadOfferMedia.mockReset().mockResolvedValue(undefined);
    renderRoute();

    await userEvent.click(
      await screen.findByRole("button", { name: "Edit logo and cover" }),
    );
    const logo = new File(["x"], "logo.png", { type: "image/png" });
    await userEvent.upload(screen.getByLabelText("Logo"), logo);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.uploadOfferMedia).toHaveBeenCalledWith("o-cps", {
        logo,
        banner: null,
      }),
    );
    expect(mocks.uploadBrandMedia).not.toHaveBeenCalled();
  });

  it("given a brand with one link > then Edit on the header saves to the brand, which the app shows first", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    mocks.getBrandPage.mockResolvedValue({ ...PAGE, link_total: 1 });
    mocks.uploadBrandMedia.mockReset().mockResolvedValue(undefined);
    mocks.uploadOfferMedia.mockReset();
    renderRoute();

    await userEvent.click(
      await screen.findByRole("button", { name: "Edit logo and cover" }),
    );
    const cover = new File(["x"], "cover.webp", { type: "image/webp" });
    await userEvent.upload(screen.getByLabelText("Cover"), cover);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.uploadBrandMedia).toHaveBeenCalledWith("b-shopee", {
        logo: null,
        banner: cover,
      }),
    );
    expect(mocks.uploadOfferMedia).not.toHaveBeenCalled();
  });

  it("given a brand with one link that has its own cover > then the header says so, as the app shows it", async () => {
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    mocks.getBrandPage.mockResolvedValue({
      ...PAGE,
      link_total: 1,
      media: { ...PAGE.media, cover_is_brand: true },
    });
    renderRoute();

    expect(
      await screen.findByText(/the brand's own cover/),
    ).toBeInTheDocument();
  });

  it("given a programme > then the page shows its cashback terms history with the stored terms, and no currency of the program's: each version carries its own (#3106, #5438)", async () => {
    mocks.fetcher.mockResolvedValue({
      ...PROGRAMME,
      currency: "VND",
      max_cap: 12.5,
      commission_store: 4,
    });
    renderRoute();
    expect((await screen.findByTestId("offer-terms-history")).textContent).toBe(
      "o-cps|12.5|4|maxCap,memberRate,offerId",
    );
  });
});

// #2890: the header's logo and cover Edit follows the API floor of its save.
// Without a brand the save is PATCH /admin/update-offer (superadmin only); with
// a brand it is POST /brand/:id/media (support, or brands:manage).
describe("BrandDetailRouteClient > role gates (#2890)", () => {
  beforeEach(() => {
    cleanup();
    mocks.formProps.length = 0;
    mocks.fetcher.mockReset();
    mocks.getBrandPage.mockReset().mockResolvedValue(PAGE);
    mocks.searchParams = new URLSearchParams();
    mocks.countrySet = "all";
    mocks.apiRole = "superadmin";
    mocks.brandsManage = true;
  });

  afterEach(() => cleanup());

  it.each([
    ["superadmin", true],
    ["super_admin", true],
    ["approver", false],
    ["support", false],
    ["ops_lead", false],
    [undefined, false],
  ] as Array<[string | undefined, boolean]>)(
    "given apiRole %s on a link that is not in a brand > then the form can edit: %s",
    async (apiRole, expected) => {
      mocks.apiRole = apiRole;
      mocks.fetcher.mockResolvedValue({ ...PROGRAMME, brand_id: null });
      renderRoute();

      await waitFor(() =>
        expect(mocks.formProps.at(-1)?.canEdit).toBe(expected),
      );
    },
  );

  it("given an approver with brands:manage on a link that is not in a brand > then there is no Edit logo and cover", async () => {
    mocks.apiRole = "approver";
    mocks.fetcher.mockResolvedValue({ ...PROGRAMME, brand_id: null });
    renderRoute();

    expect(await screen.findByText(/One tracking link/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit logo and cover" }),
    ).toBeNull();
  });

  it("given a superadmin on a link that is not in a brand > then Edit logo and cover is offered", async () => {
    mocks.fetcher.mockResolvedValue({ ...PROGRAMME, brand_id: null });
    renderRoute();

    expect(
      await screen.findByRole("button", { name: "Edit logo and cover" }),
    ).toBeInTheDocument();
  });

  it("given support with brands:manage on a brand with one link > then Edit logo and cover is offered, since the brand media save allows support", async () => {
    mocks.apiRole = "support";
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    mocks.getBrandPage.mockResolvedValue({ ...PAGE, link_total: 1 });
    renderRoute();

    expect(
      await screen.findByRole("button", { name: "Edit logo and cover" }),
    ).toBeInTheDocument();
  });

  it("given a viewer without brands:manage on a brand with one link > then there is no Edit logo and cover", async () => {
    mocks.apiRole = "viewer";
    mocks.brandsManage = false;
    mocks.fetcher.mockResolvedValue(PROGRAMME);
    mocks.getBrandPage.mockResolvedValue({ ...PAGE, link_total: 1 });
    renderRoute();

    expect(await screen.findByText(/One tracking link/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit logo and cover" }),
    ).toBeNull();
  });
});
