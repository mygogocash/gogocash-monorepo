// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { BrandPageView, BrandProgramme } from "@/types/brandPages";

const mocks = vi.hoisted(() => ({
  getBrandPage: vi.fn(),
  setBrandMainLink: vi.fn(),
  updateBrandPageInfo: vi.fn(),
  uploadBrandMedia: vi.fn(),
  deleteBrand: vi.fn(),
  getBrandDeleteWarnings: vi.fn(),
  getBrandSwitchState: vi.fn(),
  switchBrand: vi.fn(),
  listAdminActivity: vi.fn(),
  fetcher: vi.fn(),
  push: vi.fn(),
  apiRole: "superadmin" as string,
  perms: new Set<string>(["brands:manage"]),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: mocks.getBrandPage,
    setBrandMainLink: mocks.setBrandMainLink,
    updateBrandPageInfo: mocks.updateBrandPageInfo,
    uploadBrandMedia: mocks.uploadBrandMedia,
    deleteBrand: mocks.deleteBrand,
    getBrandDeleteWarnings: mocks.getBrandDeleteWarnings,
    getBrandPages: vi.fn().mockResolvedValue({
      data: [],
      page: 1,
      limit: 50,
      total: 0,
      totalPages: 0,
    }),
    previewBrandGrouping: vi.fn(),
    applyBrandGrouping: vi.fn(),
  },
}));
vi.mock("@/lib/api/adminV2BrandsMarketingApi", () => ({
  getBrandSwitchState: mocks.getBrandSwitchState,
  switchBrand: mocks.switchBrand,
}));
vi.mock("@/lib/api/activityApi", () => ({
  listAdminActivity: mocks.listAdminActivity,
}));
vi.mock("@/lib/axios/client", () => ({ fetcher: mocks.fetcher }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/brands/brand/brand-1/TH",
}));
vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.apiRole,
    can: (permission: string) => mocks.perms.has(permission),
  }),
}));

import { FRAME_ICON_PATHS } from "../../frame/frameIcons";
import { PageCrumbsProvider } from "../../frame/pageCrumbs";
import BrandPage from "./BrandPage";
import { expectTableFit } from "@/redesign/testing/tableFit";

const program = (over: Partial<BrandProgramme>): BrandProgramme => ({
  offer_id: "66f1c2a9e4b07d3a1c5e8f20",
  name: "Shopee TH - CPS",
  partner: "Involve Asia",
  source: "involve",
  state: "live",
  highest_rate: 15,
  max_cap: 500,
  currency: "THB",
  total_approval_days: 75,
  approval_is_default: false,
  tracking_days: 30,
  confirm_days: 45,
  flow_type: "three_step",
  state_at: null,
  is_main: false,
  is_worldwide: false,
  countries: ["TH"],
  main_in: [],
  ...over,
});

const CPS = program({ is_main: true, main_in: ["TH"] });
const APP = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f21",
  name: "Shopee TH - App",
  highest_rate: 3.5,
  max_cap: null,
});
const KOL = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f22",
  name: "Shopee TH - KOL",
  state: "inactive",
  highest_rate: 12.69,
});
const COUPONS = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f23",
  name: "Shopee TH - Coupons",
  partner: "Optimise",
  source: "optimise",
  state: "cashback_not_allowed",
  highest_rate: 1.4,
});
const NEW = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f24",
  name: "Shopee TH NEW",
  state: "hidden_by_partner",
  highest_rate: 5.49,
  state_at: "2026-10-08T12:00:00.000Z",
});
const MALL = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f25",
  name: "Shopee TH - Mall",
  partner: "AccessTrade",
  source: "accesstrade",
  state: "pending_review",
  highest_rate: 5.6,
  approval_is_default: true,
  total_approval_days: 60,
  state_at: "2026-10-12T08:00:00.000Z",
});

function view(over: Partial<BrandPageView> = {}): BrandPageView {
  return {
    brand: { _id: "brand-1", name: "Shopee TH", slug: "shopee-th" },
    view: "TH",
    tabs: [
      { code: "ALL", count: 7 },
      { code: "TH", count: 6 },
      { code: "SG", count: 1 },
    ],
    countries: ["TH", "SG"],
    link_total: 7,
    media: {
      logo: "",
      cover: "",
      logo_is_brand: true,
      cover_is_brand: false,
      logo_file: null,
      cover_file: null,
    },
    info: {
      name: "Shopee",
      category: "Marketplace",
      offer_display_tags: {
        brand_category_enabled: false,
        brand_category_label: "",
      } as BrandPageView["info"]["offer_display_tags"],
      top_brands: true,
      platform: true,
      upsize: {
        status: "scheduled",
        program: "Shopee TH - App",
        start_date: "2026-11-11",
        end_date: "2026-11-12",
        offer_id: APP.offer_id,
      },
      coupon: {
        live_count: 2,
        program: "Shopee TH - CPS",
        offer_id: CPS.offer_id,
      },
    },
    programmes: [MALL, KOL, APP, CPS, NEW, COUPONS],
    main_link: {
      offer_id: CPS.offer_id,
      set_by: "nok.s",
      set_at: "2026-10-10T08:02:00.000Z",
      picked_on: "country",
    },
    customer_rate: 15,
    partner_rate: 21.43,
    fee_percent: 30,
    max_cap: 500,
    max_cap_currency: "THB",
    countries_without_main: [],
    media_edit: { logo: true, cover: true },
    ...over,
  };
}

function renderPage(country = "TH") {
  const client = makeTestQueryClient();
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(BrandPage, { brandId: "brand-1", country }),
    ),
  );
}

beforeEach(() => {
  for (const fn of [
    mocks.getBrandPage,
    mocks.setBrandMainLink,
    mocks.updateBrandPageInfo,
    mocks.uploadBrandMedia,
    mocks.deleteBrand,
    mocks.getBrandDeleteWarnings,
    mocks.getBrandSwitchState,
    mocks.switchBrand,
    mocks.listAdminActivity,
    mocks.fetcher,
    mocks.push,
  ])
    fn.mockReset();
  mocks.apiRole = "superadmin";
  mocks.perms = new Set(["brands:manage"]);
  mocks.getBrandPage.mockResolvedValue(view());
  mocks.getBrandDeleteWarnings.mockResolvedValue({ warnings: [] });
  mocks.getBrandSwitchState.mockResolvedValue({
    disabled: false,
    switched_off: null,
  });
  mocks.fetcher.mockResolvedValue([
    { name: "Marketplace" },
    { name: "Fashion" },
  ]);
  mocks.listAdminActivity.mockResolvedValue({
    data: [
      {
        _id: "a1",
        occurred_at: "2026-10-10T08:02:00.000Z",
        actor_type: "admin",
        actor_label: "nok.s",
        action: "brand.main_link.set",
        entity_type: "brand",
        entity_id: "brand-1",
        summary: "Main link for TH: Shopee TH - CPS",
      },
    ],
    total: 1,
    page: 1,
    limit: 20,
  });
});

afterEach(() => {
  cleanup();
});

const programsTable = () => screen.findByRole("table", { name: "Programs" });
const rowOf = async (name: string) => {
  const table = await programsTable();
  const cell = within(table)
    .getAllByText(name)
    .find((el) => el.classList.contains("font-bold"));
  return cell?.closest('[role="row"]') as HTMLElement;
};

describe("redesign brand page", () => {
  it("shows grey blocks while the page loads", () => {
    mocks.getBrandPage.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading the brand page")).toBeInTheDocument();
  });

  it("says why it can't load and leads back to the list", async () => {
    mocks.getBrandPage.mockRejectedValue(
      Object.assign(new Error("Brand not found"), { status: 404 }),
    );
    renderPage("MY");
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("This brand page could not be loaded"),
    ).toBeInTheDocument();
    // Could not load draws the warning triangle (#5739 I2).
    expect(alert.querySelector("svg path")?.getAttribute("d")).toBe(
      FRAME_ICON_PATHS.warning,
    );
    expect(
      within(alert).getByText(
        "The brand may have no program in Malaysia, or the link is wrong. Brand not found",
      ),
    ).toBeInTheDocument();
    expect(
      within(alert).getByRole("link", { name: "Back to brands" }),
    ).toHaveAttribute("href", "/brands");
  });

  it("adds the brand's name to the breadcrumb and the tab title (#5705 P2-13, P1-8)", async () => {
    const crumbs = vi.fn();
    const client = makeTestQueryClient();
    render(
      createElement(
        PageCrumbsProvider,
        { value: crumbs },
        createElement(
          QueryClientProvider,
          { client },
          createElement(BrandPage, { brandId: "brand-1", country: "TH" }),
        ),
      ),
    );
    await screen.findByRole("heading", { name: "Shopee TH", level: 1 });
    expect(crumbs).toHaveBeenLastCalledWith(["Shopee TH"]);
    expect(document.title).toBe("Shopee TH | GoGoCash Admin");
  });

  it("heads the page with the brand, its tabs and frames", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Shopee TH", level: 1 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Marketplace · Thailand and Singapore · 7 programs"),
    ).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Country" });
    const tabs = within(nav).getAllByRole("link");
    // The chip's unit is for screen readers: "Thailand, 6 programs".
    expect(tabs.map((t) => t.textContent)).toEqual([
      "All countries, 7 programs",
      "Thailand, 6 programs",
      "Singapore, 1 program",
    ]);
    expect(tabs[1]).toHaveAttribute("aria-current", "page");
    expect(tabs[2]).toHaveAttribute("href", "/brands/brand/brand-1/SG");

    expect(screen.getByText("Thailand customers see")).toBeInTheDocument();
    // #3980 — partner rate, fee and max on the customers-see frame.
    expect(
      screen.getByText(
        "partner pays 21.43% · GoGoCash keeps 30% · max 500.00 THB",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Programs in Thailand")).toBeInTheDocument();
    expect(
      screen.getByText("2 live · 1 waiting · 1 paused · 2 inactive"),
    ).toBeInTheDocument();

    // #3984 — Brand info Upsize / Coupon rows roll up from the programmes.
    expect(
      screen.getByText("Shopee TH - App · 11/11/2026 to 12/11/2026"),
    ).toBeInTheDocument();
    const brandInfo = screen
      .getByRole("heading", { name: "Brand info" })
      .closest("section");
    expect(brandInfo).not.toBeNull();
    expect(
      within(brandInfo as HTMLElement).getByText("Scheduled"),
    ).toBeInTheDocument();
    expect(
      within(brandInfo as HTMLElement).getByText("2 live"),
    ).toBeInTheDocument();
    expect(
      within(brandInfo as HTMLElement).getByText("Shopee TH - CPS"),
    ).toBeInTheDocument();
    // #3980 — slug with Copy on Brand info.
    expect(
      within(brandInfo as HTMLElement).getByText("shopee-th"),
    ).toBeInTheDocument();
    expect(
      within(brandInfo as HTMLElement).getByRole("button", {
        name: "Copy slug shopee-th",
      }),
    ).toBeInTheDocument();
  });

  // #4365, review round 3, finding M2: a purchase in any currency but THB is
  // paid out in USD, so a VND program's Max cap of 500 is a 500 USD cap. The
  // page says so, as the program page and the classic screens do (#2849).
  it("shows a VND program's Max cap in USD, the currency its purchases are paid out in, on the frame and in its row (#4365)", async () => {
    const vnd = { ...CPS, currency: "VND" };
    mocks.getBrandPage.mockResolvedValue(
      view({
        programmes: [MALL, KOL, APP, vnd, NEW, COUPONS],
        max_cap_currency: "VND",
      }),
    );
    renderPage();

    expect(
      await screen.findByText(
        "partner pays 21.43% · GoGoCash keeps 30% · max 500.00 USD",
      ),
    ).toBeInTheDocument();
    const cps = await rowOf("Shopee TH - CPS");
    expect(within(cps).getByText("Max 500.00 USD")).toBeInTheDocument();
    expect(screen.queryByText(/VND/)).not.toBeInTheDocument();
  });

  // #4365, review round 4, finding L3: money is cut, never rounded (#3106),
  // as on the program page and the classic screens. A cap written with more
  // decimals (by the API or MCP) reads 99.99, never 100.00.
  it("cuts a Max cap of 99.999 to 99.99 on the frame and in its row, never rounding it up", async () => {
    mocks.getBrandPage.mockResolvedValue(
      view({
        programmes: [MALL, KOL, APP, { ...CPS, max_cap: 99.999 }, NEW, COUPONS],
        max_cap: 99.999,
      }),
    );
    renderPage();

    expect(
      await screen.findByText(
        "partner pays 21.43% · GoGoCash keeps 30% · max 99.99 THB",
      ),
    ).toBeInTheDocument();
    const cps = await rowOf("Shopee TH - CPS");
    expect(within(cps).getByText("Max 99.99 THB")).toBeInTheDocument();
    expect(screen.queryByText(/100\.00/)).not.toBeInTheDocument();
  });

  it("lists the Primary first, then Live, Inactive, Paused and Waiting for review (#4537: Main link is now Primary)", async () => {
    renderPage();
    const table = await programsTable();
    const names = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector(".font-bold")?.textContent);
    expect(names).toEqual([
      "Shopee TH - CPS",
      "Shopee TH - App",
      "Shopee TH - KOL",
      "Shopee TH - Coupons",
      "Shopee TH NEW",
      "Shopee TH - Mall",
    ]);

    const cps = await rowOf("Shopee TH - CPS");
    expect(within(cps).getByText("Primary")).toBeInTheDocument();
    expect(within(cps).getByText("15.00%")).toBeInTheDocument();
    expect(within(cps).getByText("Max 500.00 THB")).toBeInTheDocument();
    expect(within(cps).getByText("75 days")).toBeInTheDocument();
    expect(
      within(cps).getByText("30 to confirm · 45 to pay"),
    ).toBeInTheDocument();
    expect(
      within(cps).getByRole("link", { name: "Open Shopee TH - CPS" }),
    ).toHaveAttribute("href", `/brands/${CPS.offer_id}?country=TH`);

    const app = await rowOf("Shopee TH - App");
    expect(within(app).getByText("No max cap")).toBeInTheDocument();

    const coupons = await rowOf("Shopee TH - Coupons");
    expect(within(coupons).getByText("Inactive")).toBeInTheDocument();
    expect(
      within(coupons).getByText("Cashback not allowed"),
    ).toBeInTheDocument();
    expect(
      within(coupons).getByRole("button", {
        name: "Make primary Shopee TH - Coupons",
      }),
    ).toBeDisabled();

    const mall = await rowOf("Shopee TH - Mall");
    expect(within(mall).getByText("Waiting for review")).toBeInTheDocument();
    expect(within(mall).getByText("Applied 12/10/2026")).toBeInTheDocument();
    expect(within(mall).getByText("Default period")).toBeInTheDocument();
    const paused = await rowOf("Shopee TH NEW");
    expect(within(paused).getByText("Paused")).toBeInTheDocument();
    expect(within(paused).getByText("Since 08/10/2026")).toBeInTheDocument();
  });

  it("makes a live program the Primary and says what members now see", async () => {
    mocks.setBrandMainLink.mockResolvedValue(
      view({
        programmes: [
          MALL,
          KOL,
          { ...APP, is_main: true },
          { ...CPS, is_main: false },
          NEW,
          COUPONS,
        ],
        main_link: {
          offer_id: APP.offer_id,
          set_by: "admin.ad",
          set_at: "2026-10-15T02:30:00.000Z",
          picked_on: "country",
        },
        customer_rate: 3.5,
      }),
    );
    renderPage();
    const app = await rowOf("Shopee TH - App");
    await act(async () => {});
    fireEvent.click(
      within(app).getByRole("button", {
        name: "Make primary Shopee TH - App",
      }),
    );
    await waitFor(() =>
      expect(mocks.setBrandMainLink).toHaveBeenCalledWith(
        "brand-1",
        "TH",
        APP.offer_id,
      ),
    );
    const toast = (
      await screen.findByText("Shopee TH - App is the Primary")
    ).closest('[role="status"]') as HTMLElement;
    expect(
      within(toast).getByText("Shopee TH - App is the Primary"),
    ).toBeInTheDocument();
    expect(
      within(toast).getByText(
        /^Thailand customers now see 3\.50%\. Recorded as admin\.ad · /,
      ),
    ).toBeInTheDocument();
    expect(
      within(await rowOf("Shopee TH - App")).getByText("Primary"),
    ).toBeInTheDocument();
  });

  it("shows the API's reason when the Primary can't change", async () => {
    mocks.setBrandMainLink.mockRejectedValue(
      Object.assign(new Error("Only a superadmin can change the main link"), {
        status: 403,
      }),
    );
    renderPage();
    const app = await rowOf("Shopee TH - App");
    await act(async () => {});
    fireEvent.click(
      within(app).getByRole("button", {
        name: "Make primary Shopee TH - App",
      }),
    );
    expect(
      await screen.findByText("Only a superadmin can change the main link"),
    ).toHaveAttribute("role", "alert");
  });

  it("filters the programs by status, partner and offer ID", async () => {
    renderPage();
    const table = await programsTable();
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "inactive" },
    });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(screen.getByText("2 of 6")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "AccessTrade" },
    });
    expect(within(table).getAllByRole("row")).toHaveLength(2);

    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "" },
    });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search programs" }),
      {
        target: { value: "8F24" },
      },
    );
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getAllByText("Shopee TH NEW")[0]).toBeInTheDocument();
  });

  it("no program matches > Clear filters puts the search, Status and Partner back and lists all six again (#5812 review M3)", async () => {
    renderPage();
    await programsTable();
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "inactive" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "AccessTrade" },
    });
    const search = screen.getByRole("searchbox", { name: "Search programs" });
    fireEvent.change(search, { target: { value: "no such offer" } });
    expect(
      screen.getByText("No programs match these filters"),
    ).toBeInTheDocument();
    const clear = screen.getByRole("button", { name: "Clear filters" });
    clear.focus();
    fireEvent.click(clear);
    expect(search).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Partner" })).toHaveValue("");
    const table = await programsTable();
    expect(within(table).getAllByRole("row")).toHaveLength(7);
    expect(document.activeElement).not.toBe(document.body);
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered (#5812 review r2, M1). Partner alone
  // always finds a program: its choices are the partners on this page.
  it("only a Status no program has > No programs match these filters, with Clear filters (#5812 review r2, M1)", async () => {
    mocks.getBrandPage.mockResolvedValue(
      view({ programmes: [MALL, KOL, APP, CPS, COUPONS] }),
    );
    renderPage();
    await programsTable();
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "paused" },
    });
    expect(
      screen.getByText("No programs match these filters"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clear filters" }),
    ).toBeInTheDocument();
  });

  it("only a search that matches nothing > No programs match these filters, with Clear filters (#5812 review r2, M1)", async () => {
    renderPage();
    await programsTable();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search programs" }),
      { target: { value: "no such offer" } },
    );
    expect(
      screen.getByText("No programs match these filters"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clear filters" }),
    ).toBeInTheDocument();
  });

  it("asks for a Primary where a country has none", async () => {
    mocks.getBrandPage.mockResolvedValue(
      view({
        countries_without_main: ["TH"],
        main_link: null,
        customer_rate: null,
        partner_rate: null,
        max_cap: null,
        programmes: [MALL, KOL, APP, { ...CPS, is_main: false }, NEW, COUPONS],
      }),
    );
    renderPage();
    expect(
      await screen.findByText(
        "No Primary in Thailand yet. Pick one of the live programs with Make primary.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("No Primary yet")).toBeInTheDocument();
  });

  it("edits the brand info and saves only what changed", async () => {
    mocks.updateBrandPageInfo.mockResolvedValue(
      view({
        info: { ...view().info, name: "Shopee Thailand", top_brands: false },
      }),
    );
    renderPage();
    await screen.findByRole("heading", { name: "Brand info" });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "  Shopee Thailand " },
    });
    fireEvent.click(screen.getByRole("switch", { name: "Top brand" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateBrandPageInfo).toHaveBeenCalledWith("brand-1", "TH", {
        name: "Shopee Thailand",
        platform: true,
        offer_display_tags: {
          brand_category_enabled: false,
          brand_category_label: "",
        },
        top_brands: false,
      }),
    );
    expect(await screen.findByText("Brand info saved")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Save changes" }),
    ).not.toBeInTheDocument();
  });

  it("sends the picked category in the display tags", async () => {
    mocks.updateBrandPageInfo.mockResolvedValue(view());
    renderPage();
    await screen.findByRole("heading", { name: "Brand info" });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const select = screen.getByRole("combobox", { name: "Category" });
    await waitFor(() => expect(select).not.toBeDisabled());
    fireEvent.change(select, { target: { value: "Fashion" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateBrandPageInfo).toHaveBeenCalledWith("brand-1", "TH", {
        name: "Shopee",
        platform: true,
        offer_display_tags: {
          brand_category_enabled: true,
          brand_category_label: "Fashion",
        },
      }),
    );
  });

  it("closes without a request when nothing changed, and Cancel puts the values back", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Brand info" });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Something else" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Shopee");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Save changes" }),
      ).not.toBeInTheDocument(),
    );
    expect(mocks.updateBrandPageInfo).not.toHaveBeenCalled();
  });

  it("replaces the square logo after Save, and keeps the cover for who may change it", async () => {
    mocks.getBrandPage.mockResolvedValue(
      view({ media_edit: { logo: true, cover: false } }),
    );
    mocks.uploadBrandMedia.mockResolvedValue(undefined);
    renderPage();
    await screen.findByRole("heading", { name: "Logo and cover" });
    expect(
      screen.queryByRole("button", { name: "Replace cover" }),
    ).not.toBeInTheDocument();
    const file = new File(["png"], "shopee-square.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Pick a new square logo"), {
      target: { files: [file] },
    });
    expect(screen.getByText("shopee-square.png")).toBeInTheDocument();
    expect(screen.getByText("Not saved yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save logo" }));
    await waitFor(() =>
      expect(mocks.uploadBrandMedia).toHaveBeenCalledWith("brand-1", {
        logo: file,
        banner: null,
      }),
    );
    expect(await screen.findByText("Square logo saved")).toBeInTheDocument();
  });

  it("hides the media and switch-off actions without brands:manage", async () => {
    mocks.perms = new Set();
    renderPage();
    await screen.findByRole("heading", { name: "Logo and cover" });
    expect(
      screen.queryByRole("button", { name: /Replace/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch off brand" }),
    ).not.toBeInTheDocument();
  });

  it("superadmin sees Add program next to Programs (#3983)", async () => {
    renderPage();
    await programsTable();
    expect(
      screen.getByRole("button", { name: "Add program" }),
    ).toBeInTheDocument();
  });

  it("viewer does not see Add program (#3983)", async () => {
    mocks.apiRole = "viewer";
    mocks.perms = new Set();
    renderPage();
    await programsTable();
    expect(
      screen.queryByRole("button", { name: "Add program" }),
    ).not.toBeInTheDocument();
  });

  it("switches the brand off with a reason, keeps the page, and offers Switch on again", async () => {
    const reason = "Partner contract paused until 01/11/2026";
    mocks.switchBrand.mockResolvedValue({
      id: "brand-1",
      on: false,
      programs: 6,
      switched_off: {
        reason,
        by: "ops@gogocash.co",
        at: "2026-10-31T03:00:00.000Z",
        program_count: 6,
      },
    });
    renderPage();
    await screen.findByRole("heading", { name: "Switch off Shopee TH" });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Switch off brand" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch off brand" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off Shopee TH?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Switch off Shopee TH",
    });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), {
      target: { value: reason },
    });
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(mocks.switchBrand).toHaveBeenCalledWith("brand-1", {
        on: false,
        reason,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "Shopee TH is switched off" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Switch on again" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Switched off Shopee TH")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Members no longer see it. Its 6 programs are kept and come back when you switch it on again.",
      ),
    ).toBeInTheDocument();
    // It no longer deletes, and the page stays open.
    expect(mocks.deleteBrand).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("switches a switched-off brand on again from the same page", async () => {
    mocks.getBrandSwitchState.mockResolvedValue({
      disabled: true,
      switched_off: {
        reason: "Partner contract paused until 01/11/2026",
        by: "nok.s",
        at: "2026-10-30T09:15:00.000Z",
        program_count: 6,
      },
    });
    mocks.switchBrand.mockResolvedValue({
      id: "brand-1",
      on: true,
      programs: 6,
      switched_off: null,
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch on again" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Switch Shopee TH on again?",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch Shopee TH on again" }),
    );

    await waitFor(() =>
      expect(mocks.switchBrand).toHaveBeenCalledWith("brand-1", { on: true }),
    );
    expect(await screen.findByText("Shopee TH is on again")).toBeTruthy();
    expect(
      await screen.findByRole("heading", { name: "Switch off Shopee TH" }),
    ).toBeInTheDocument();
  });

  it("shows the API's words when the switch is refused", async () => {
    mocks.switchBrand.mockRejectedValue(
      Object.assign(
        new Error("This record is outside your assigned markets."),
        {
          status: 403,
        },
      ),
    );
    renderPage();
    await screen.findByRole("heading", { name: "Switch off Shopee TH" });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Switch off brand" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch off brand" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), {
      target: { value: "Paused" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch off Shopee TH" }),
    );

    expect(
      await within(dialog).findByText(
        "This record is outside your assigned markets.",
      ),
    ).toBeInTheDocument();
  });

  it("reads the switch state again after a refusal", async () => {
    mocks.switchBrand.mockRejectedValue(
      Object.assign(new Error("Shopee TH is already switched off."), {
        status: 409,
      }),
    );
    renderPage();
    await screen.findByRole("heading", { name: "Switch off Shopee TH" });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Switch off brand" }),
      ).toBeEnabled(),
    );
    expect(mocks.getBrandSwitchState).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Switch off brand" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), {
      target: { value: "Paused" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch off Shopee TH" }),
    );
    await within(dialog).findByText("Shopee TH is already switched off.");
    await waitFor(() =>
      expect(mocks.getBrandSwitchState).toHaveBeenCalledTimes(2),
    );
  });

  it("says a deleted brand is deleted, and offers no switch", async () => {
    mocks.getBrandSwitchState.mockResolvedValue({
      disabled: true,
      switched_off: null,
    });
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Shopee TH is deleted" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch off brand" }),
    ).not.toBeInTheDocument();
  });

  it("reads the switch state only for an admin who may switch", async () => {
    mocks.perms = new Set();
    renderPage();
    await screen.findByRole("heading", { name: "Logo and cover" });
    expect(mocks.getBrandSwitchState).not.toHaveBeenCalled();
  });

  it("lists the brand's change history from the activity log", async () => {
    renderPage();
    expect(
      await screen.findByText("Main link for TH: Shopee TH - CPS"),
    ).toBeInTheDocument();
    expect(screen.getByText("By nok.s")).toBeInTheDocument();
    expect(mocks.listAdminActivity).toHaveBeenCalledWith(
      { brand_id: "brand-1", limit: 20 },
      expect.anything(),
    );
  });

  it("shows only the programs frame on the All countries tab", async () => {
    mocks.getBrandPage.mockResolvedValue(view({ view: "ALL" }));
    renderPage("ALL");
    expect(
      await screen.findByText("Programs in all countries"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/customers see$/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /A Primary picked on this tab is used in every country it works in\./,
      ),
    ).toBeInTheDocument();
  });
});

// #4356 (hand-off from #2890 slice 2): `PATCH /admin/brand-pages/:brandId/
// :country` is `@Roles('superadmin')` on the API, so every other role got a
// 403 from Brand info Edit. As on the classic page, only a Super Admin is
// offered Edit, and everyone else reads who can change it. The other roles
// keep `brands:manage` here: the catalog permission does not open this save.
describe("who may change Brand info (#4356)", () => {
  const brandInfo = async () => {
    const heading = await screen.findByRole("heading", { name: "Brand info" });
    return within(heading.closest("section") as HTMLElement);
  };

  it.each([
    ["approver"],
    ["support"],
    ["viewer"],
    ["admin"],
    ["ops_lead"],
    [undefined],
  ])(
    "given the %s role > then Brand info has no Edit and says only a Super Admin can change it",
    async (role) => {
      mocks.apiRole = role as unknown as string;
      renderPage();
      const card = await brandInfo();
      expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(
        card.getByText("Only a Super Admin can change brand info."),
      ).toBeInTheDocument();
      expect(card.queryByRole("textbox", { name: "Name" })).toBeNull();
      expect(card.getByText("Shopee")).toBeInTheDocument();
      expect(mocks.updateBrandPageInfo).not.toHaveBeenCalled();
    },
  );

  it("given a Super Admin whose role changes while the form is open > then the form closes, with nothing to save", async () => {
    const client = makeTestQueryClient();
    const tree = () =>
      createElement(
        QueryClientProvider,
        { client },
        createElement(BrandPage, { brandId: "brand-1", country: "TH" }),
      );
    const { rerender } = render(tree());
    const card = await brandInfo();
    await act(async () => {});
    fireEvent.click(card.getByRole("button", { name: "Edit" }));
    expect(card.getByRole("textbox", { name: "Name" })).toBeInTheDocument();

    mocks.apiRole = "approver";
    rerender(tree());
    expect(card.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(card.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(
      card.getByText("Only a Super Admin can change brand info."),
    ).toBeInTheDocument();
  });

  it.each([["superadmin"], ["super_admin"]])(
    "given the %s role > then Brand info offers Edit, with no note",
    async (role) => {
      mocks.apiRole = role;
      renderPage();
      const card = await brandInfo();
      expect(card.getByRole("button", { name: "Edit" })).toBeInTheDocument();
      expect(
        card.queryByText("Only a Super Admin can change brand info."),
      ).toBeNull();
    },
  );
});

describe("redesign brand page programs below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each program as a card named for its program and partner, with its status, rate, approval and Open link", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Programs" });
    const cards = expectCards("Programs", "Shopee TH - CPS, Involve Asia");
    expect(cards.length).toBeGreaterThan(1);
    expect(screen.queryByRole("table", { name: "Programs" })).toBeNull();
    expectCardParts(cards[0], {
      status: "Live",
      facts: ["Customers see", "Approval", "Country"],
      folded: ["Program"],
      action: "Open Shopee TH - CPS",
    });
    for (const card of cards) {
      expect(
        within(card).getByRole("link", { name: /^Open / }),
      ).toBeInTheDocument();
    }
  });
});

describe("the table fits its frame (#5707 UX review, P1-1 and P2-9)", () => {
  it("pins Program and its actions, hides Approval below 1440px, and at 1280 it fits with no forced 1000px", async () => {
    renderPage();
    expectTableFit(await programsTable(), {
      pinStart: "Program",
      pinEnd: "Actions",
      low: ["Approval"],
      fitsAt1280: true,
    });
  });
});
