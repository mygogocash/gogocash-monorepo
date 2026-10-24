// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

import type {
  BrandListRow,
  BrandPagesQuery,
  BrandPagesResponse,
} from "@/types/brandPages";

const mocks = vi.hoisted(() => ({
  getBrandPages: vi.fn(),
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | string[],
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getBrandPages: mocks.getBrandPages },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => mocks.searchParams,
  usePathname: () => "/brands",
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: mocks.countrySet,
    apiRole: mocks.apiRole,
  }),
}));

import BrandsListPage from "./BrandsListPage";
import BrandsRoute from "./BrandsRoute";

const SHOPEE: BrandListRow = {
  kind: "brand",
  brand_id: "brand-shopee",
  offer_id: null,
  name: "Shopee TH",
  category: "Marketplace",
  logo: "",
  programmes: [
    {
      offer_id: "66f1c2a9e4b07d3a1c5e8f20",
      name: "Shopee TH - CPS",
      partner: "Involve Asia",
      state: "live",
    },
    {
      offer_id: "66f1c2a9e4b07d3a1c5e8f21",
      name: "Shopee TH - Mall",
      partner: "AccessTrade",
      state: "pending_review",
    },
  ],
  main_link: {
    offer_id: "66f1c2a9e4b07d3a1c5e8f20",
    name: "Shopee TH - CPS",
  },
  customer_rate: 4.005,
  status: "live",
  worldwide: false,
};

const LAZADA: BrandListRow = {
  ...SHOPEE,
  brand_id: "brand-lazada",
  name: "Lazada TH",
  programmes: [
    {
      offer_id: "l1",
      name: "Lazada TH - CPS",
      partner: "Involve Asia",
      state: "live",
    },
    {
      offer_id: "l2",
      name: "Lazada TH - App",
      partner: "AccessTrade",
      state: "live",
    },
    {
      offer_id: "l3",
      name: "Lazada TH - KOL",
      partner: "Optimise",
      state: "inactive",
    },
  ],
  main_link: null,
  customer_rate: null,
};

const BATA: BrandListRow = {
  kind: "programme",
  brand_id: null,
  offer_id: "bata-offer",
  name: "Bata TH",
  category: "Fashion",
  logo: "",
  programmes: [
    {
      offer_id: "bata-offer",
      name: "Bata TH - CPS",
      partner: "Optimise",
      state: "cashback_not_allowed",
    },
  ],
  main_link: null,
  customer_rate: null,
  status: "inactive",
  worldwide: false,
};

function page(
  rows: BrandListRow[],
  total: number,
  query: Partial<BrandPagesQuery> = {},
): BrandPagesResponse {
  const limit = query.limit ?? 10;
  return {
    data: rows,
    page: query.page ?? 1,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  };
}

/** The country's totals (12 brands, 9 live) and the list for anything else. */
function answer(rows: BrandListRow[] = [SHOPEE, LAZADA, BATA], listTotal = 3) {
  mocks.getBrandPages.mockImplementation(async (query: BrandPagesQuery) => {
    if (query.limit === 1 && !query.status) return page([SHOPEE], 12, query);
    if (query.limit === 1 && query.status === "live")
      return page([SHOPEE], 9, query);
    return page(rows, listTotal, query);
  });
}

function wrap(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(createElement(QueryClientProvider, { client }, node));
}

const listCalls = () =>
  mocks.getBrandPages.mock.calls
    .map(([query]) => query as BrandPagesQuery)
    .filter((query) => query.limit !== 1);
const lastListCall = () => listCalls().at(-1);

beforeEach(() => {
  mocks.getBrandPages.mockReset();
  mocks.searchParams = new URLSearchParams();
  mocks.countrySet = "all";
  mocks.apiRole = "superadmin";
});

afterEach(() => {
  cleanup();
});

describe("redesign Brands list", () => {
  it("shows grey rows in the table's shape while the brands load", () => {
    mocks.getBrandPages.mockReturnValue(new Promise(() => {}));
    wrap(createElement(BrandsListPage));
    expect(
      screen
        .getByRole("table", { name: "Loading brands" })
        .closest("[aria-busy]"),
    ).toHaveAttribute("aria-busy", "true");
    // The frames and filters stay in place.
    expect(screen.getByText("Brands in Thailand")).toBeInTheDocument();
    expect(
      screen.getByRole("searchbox", { name: "Search brands" }),
    ).toBeInTheDocument();
  });

  it("lists Thailand's brands with their main link, rate and status", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    const table = await screen.findByRole("table", { name: "Brands" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(4);

    const shopee = rows[1];
    expect(within(shopee).getAllByText("Shopee TH")[0]).toHaveClass(
      "font-bold",
    );
    expect(within(shopee).getByText("Marketplace")).toBeInTheDocument();
    expect(within(shopee).getByText("2 programs")).toBeInTheDocument();
    expect(within(shopee).getByText("Involve Asia")).toBeInTheDocument();
    expect(within(shopee).getByText("Shopee TH - CPS")).toBeInTheDocument();
    expect(
      within(shopee).getByRole("button", {
        name: "Copy offer ID 66f1c2a9e4b07d3a1c5e8f20",
      }),
    ).toBeInTheDocument();
    // #3106: a rate is cut to 2 decimals, never rounded.
    expect(within(shopee).getByText("4.00%")).toBeInTheDocument();
    expect(within(shopee).getByText("Live")).toBeInTheDocument();
    expect(
      within(shopee).getByRole("link", { name: "Open Shopee TH" }),
    ).toHaveAttribute("href", "/brands/brand/brand-shopee/TH");

    const lazada = rows[2];
    expect(within(lazada).getByText("Not chosen yet")).toBeInTheDocument();
    expect(
      within(lazada).getByText("Pick one of 2 programs"),
    ).toBeInTheDocument();

    const bata = rows[3];
    expect(within(bata).getByText("Inactive")).toBeInTheDocument();
    expect(within(bata).getAllByText("No live program")).toHaveLength(2);
    // A link not grouped into a brand opens its own page.
    expect(
      within(bata).getByRole("link", { name: "Open Bata TH" }),
    ).toHaveAttribute("href", "/brands/bata-offer");

    expect(screen.getByText("3 of 3")).toBeInTheDocument();
    expect(lastListCall()).toEqual({ country: "TH", page: 1, limit: 10 });
  });

  it("counts the whole country in the frames, whatever the filters", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    expect(await screen.findByText("9 live · 3 inactive")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Live 9, inactive 3" }),
    ).toBeInTheDocument();
    expect(mocks.getBrandPages).toHaveBeenCalledWith({
      country: "TH",
      limit: 1,
    });
    expect(mocks.getBrandPages).toHaveBeenCalledWith({
      country: "TH",
      status: "live",
      limit: 1,
    });
  });

  it("filters to inactive brands from the Inactive frame and back", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    const frame = await screen.findByRole("button", {
      name: /Inactive[\s\S]*members don't see them/,
    });
    await act(async () => {});
    fireEvent.click(frame);
    await waitFor(() =>
      expect(lastListCall()).toEqual({
        country: "TH",
        page: 1,
        limit: 10,
        status: "inactive",
      }),
    );
    expect(frame).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
      "inactive",
    );
    expect(
      screen.getByText(/Inactive brands in Thailand, A to Z/),
    ).toBeInTheDocument();

    fireEvent.click(frame);
    await waitFor(() =>
      expect(lastListCall()).toEqual({ country: "TH", page: 1, limit: 10 }),
    );
    expect(frame).toHaveAttribute("aria-pressed", "false");
  });

  it("sends the status, programs and search filters to the API", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });

    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "live" },
    });
    await waitFor(() => expect(lastListCall()?.status).toBe("live"));

    fireEvent.change(screen.getByRole("combobox", { name: "Programs" }), {
      target: { value: "multi" },
    });
    await waitFor(() => expect(lastListCall()?.multi).toBe("true"));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search brands" }), {
      target: { value: "  shopee " },
    });
    await waitFor(() =>
      expect(lastListCall()).toEqual({
        country: "TH",
        page: 1,
        limit: 10,
        status: "live",
        multi: "true",
        search: "shopee",
      }),
    );
  });

  it("pages through the API and resets to page 1 when the page size changes", async () => {
    answer([SHOPEE, LAZADA, BATA], 23);
    wrap(createElement(BrandsListPage));
    await screen.findByText("Showing 1 to 10 of 23 results");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListCall()?.page).toBe(2));

    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), {
      target: { value: "25" },
    });
    await waitFor(() =>
      expect(lastListCall()).toEqual({ country: "TH", page: 1, limit: 25 }),
    );
  });

  it("says why the list could not load and tries again", async () => {
    mocks.getBrandPages.mockImplementation(async (query: BrandPagesQuery) => {
      if (query.limit === 1) return page([], 0, query);
      throw Object.assign(new Error("Brand pages are resting"), {
        status: 503,
      });
    });
    wrap(createElement(BrandsListPage));
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("The brands could not be loaded"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("Brand pages are resting"),
    ).toBeInTheDocument();

    const before = listCalls().length;
    answer();
    await act(async () => {});
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await screen.findByRole("table", { name: "Brands" });
    expect(listCalls().length).toBeGreaterThan(before);
  });

  it("keeps the search row when a search finds nothing", async () => {
    answer([], 0);
    wrap(createElement(BrandsListPage));
    await screen.findByText("No brands in Thailand yet");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search brands" }), {
      target: { value: "zalora" },
    });
    expect(
      await screen.findByText('No brands match "zalora" in Thailand'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("searchbox", { name: "Search brands" }),
    ).toHaveValue("zalora");
    expect(
      screen.getAllByRole("link", { name: "Create brand" }).at(-1),
    ).toHaveAttribute("href", "/brands/create-brand");
  });

  it("opens the country in the URL, with Worldwide first and the rest under More countries", async () => {
    mocks.searchParams = new URLSearchParams("country=sg");
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    expect(lastListCall()?.country).toBe("SG");
    expect(screen.getByText("Brands in Singapore")).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Country" });
    const tabs = within(nav).getAllByRole("link");
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Worldwide",
      "Thailand",
      "Singapore",
      "Malaysia",
      "Indonesia",
      "Philippines",
    ]);
    expect(tabs[0]).toHaveAttribute("href", "/brands?country=GLOBAL");
    expect(
      within(nav).getByRole("link", { name: "Singapore" }),
    ).toHaveAttribute("aria-current", "page");

    const more = within(nav).getByRole("button", { name: "More countries" });
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("dialog", { name: "Pick a country" });
    expect(within(menu).getByRole("link", { name: "Vietnam" })).toHaveAttribute(
      "href",
      "/brands?country=VN",
    );
    fireEvent.change(
      within(menu).getByRole("searchbox", { name: "Search countries" }),
      {
        target: { value: "japan" },
      },
    );
    expect(
      within(menu).getByText('No country matches "japan"'),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("names the country picked from More countries on its button", async () => {
    mocks.searchParams = new URLSearchParams("country=VN");
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    expect(lastListCall()?.country).toBe("VN");
    expect(screen.getByRole("button", { name: "Vietnam" })).toBeInTheDocument();
  });

  it("gives a country admin only their own countries and hides Group links", async () => {
    mocks.countrySet = ["SG", "TH"];
    mocks.apiRole = "admin";
    mocks.searchParams = new URLSearchParams("country=GLOBAL");
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    // Out of scope in the URL falls back to Thailand.
    expect(lastListCall()?.country).toBe("TH");
    const nav = screen.getByRole("navigation", { name: "Country" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((t) => t.textContent),
    ).toEqual(["Thailand", "Singapore"]);
    expect(within(nav).queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Group links" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "All tracking links" }),
    ).toHaveAttribute("href", "/brands?view=links");
  });

  it("shows Group links to a superadmin", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    expect(screen.getByRole("link", { name: "Group links" })).toHaveAttribute(
      "href",
      "/brands/grouping",
    );
  });
});

describe("redesign Brands route", () => {
  const legacy = createElement("p", null, "Today's Brands page");

  it("redesigns only the Brands view", async () => {
    answer();
    wrap(createElement(BrandsRoute, { legacy }));
    expect(
      await screen.findByRole("heading", { name: "Brands", level: 1 }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Today's Brands page")).not.toBeInTheDocument();
  });

  it.each([
    "tab=commission",
    "tab=policy",
    "tab=deeplink",
    "tab=top-brands",
    "tab=landing-rails",
    "tab=category",
    "tab=new-offer",
    "view=links",
    "status=pending_review",
  ])("keeps today's page for ?%s", (search) => {
    mocks.searchParams = new URLSearchParams(search);
    wrap(createElement(BrandsRoute, { legacy }));
    expect(screen.getByText("Today's Brands page")).toBeInTheDocument();
    expect(mocks.getBrandPages).not.toHaveBeenCalled();
  });
});
