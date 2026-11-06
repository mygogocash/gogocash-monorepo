// @vitest-environment happy-dom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AdminV2BrandListCounts,
  AdminV2BrandListSummary,
  AdminV2SummaryResponse,
} from "@gogocash/contracts";
import {
  makeTestQueryClient,
  renderWithAppQueryClient,
} from "@/redesign/testing/appQueryClient";
import type {
  BrandListRow,
  BrandPagesQuery,
  BrandPagesResponse,
} from "@/types/brandPages";

const mocks = vi.hoisted(() => ({
  getBrandPages: vi.fn(),
  getBrandListSummary: vi.fn(),
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | string[],
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getBrandPages: mocks.getBrandPages },
}));

vi.mock("@/lib/api/adminV2BrandsMarketingApi", () => ({
  getBrandListSummary: mocks.getBrandListSummary,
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

/** One country's frames as `GET /admin/brand-pages/summary` answers them. */
const COUNTS: AdminV2BrandListCounts = {
  brands_live: 9,
  brands_inactive: 3,
  programs_live: 14,
  programs_inactive: 5,
  programs_hidden_by_partner: 2,
  programs_pending_review: 4,
  programs_rejected: 1,
  programs_cashback_not_allowed: 1,
};

/**
 * The tab counts as the server keys them: GLOBAL for Worldwide, and only the
 * countries a programme names (the Philippines has none here; Japan has no
 * tab on this page).
 */
const ITEMS: AdminV2BrandListSummary["items"] = {
  GLOBAL: { counts: { brands: 5 } },
  ID: { counts: { brands: 22 } },
  JP: { counts: { brands: 3 } },
  MY: { counts: { brands: 37 } },
  SG: { counts: { brands: 41 } },
  TH: { counts: { brands: 128 } },
  VN: { counts: { brands: 15 } },
};

function summaryOf(
  counts: AdminV2BrandListCounts = COUNTS,
  items: AdminV2BrandListSummary["items"] = ITEMS,
): AdminV2SummaryResponse<AdminV2BrandListSummary> {
  return {
    summary: { counts, totals: {}, items, asOf: "2026-11-06T05:00:00.000Z" },
  };
}

/** The list for any query, and the summary for any country. */
function answer(rows: BrandListRow[] = [SHOPEE, LAZADA, BATA], listTotal = 3) {
  mocks.getBrandPages.mockImplementation(async (query: BrandPagesQuery) =>
    page(rows, listTotal, query),
  );
  mocks.getBrandListSummary.mockResolvedValue(summaryOf());
}

function wrap(node: Parameters<typeof renderWithAppQueryClient>[0]) {
  return renderWithAppQueryClient(node);
}

const listCalls = () =>
  mocks.getBrandPages.mock.calls.map(([query]) => query as BrandPagesQuery);
const lastListCall = () => listCalls().at(-1);

/** A frame button by its label: the label starts its accessible name. */
const frameNamed = (label: string) =>
  screen.findByRole("button", { name: new RegExp(`^${label}`) });

/** A country link's own name, without the count chip after it. */
const tabName = (link: HTMLElement) => link.childNodes[0]?.textContent;
/** The count chip after a country's name, or null when it has none. */
const tabCount = (link: HTMLElement) => link.childNodes[1]?.textContent ?? null;

beforeEach(() => {
  mocks.getBrandPages.mockReset();
  mocks.getBrandListSummary.mockReset();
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
    mocks.getBrandListSummary.mockReturnValue(new Promise(() => {}));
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

  it("draws a dash, never 0, in every frame while the counts load", async () => {
    answer();
    mocks.getBrandListSummary.mockReturnValue(new Promise(() => {}));
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    for (const label of [
      "Waiting for review",
      "Paused",
      "Cashback not allowed",
      "Inactive",
    ]) {
      const frame = await frameNamed(label);
      expect(within(frame).getByText("—")).toBeInTheDocument();
      expect(within(frame).queryByText("0")).not.toBeInTheDocument();
    }
    expect(
      screen.getByRole("img", { name: "Counting brands" }),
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

  it("counts the whole country from the summary route, with no list reads for the frames", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    expect(await screen.findByText("9 live · 3 inactive")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Live 9, inactive 3" }),
    ).toBeInTheDocument();
    // The summary takes the country only: any other key is a 400.
    expect(mocks.getBrandListSummary.mock.calls).toEqual([[{ country: "TH" }]]);
    // Every list read is the table's own: no `limit: 1` count reads.
    expect(listCalls()).toEqual([{ country: "TH", page: 1, limit: 10 }]);
  });

  it("draws Waiting for review, Paused and Cashback not allowed from the summary's program counts", async () => {
    answer();
    mocks.getBrandListSummary.mockResolvedValue(
      summaryOf({
        ...COUNTS,
        programs_pending_review: 1234,
        programs_hidden_by_partner: 2,
        programs_cashback_not_allowed: 1,
        brands_inactive: 1,
      }),
    );
    wrap(createElement(BrandsListPage));
    await screen.findByText("9 live · 1 inactive");

    const waiting = await frameNamed("Waiting for review");
    expect(within(waiting).getByText("1,234")).toBeInTheDocument();
    expect(within(waiting).getByText("programs")).toBeInTheDocument();
    expect(
      within(waiting).getByText("waiting for the partner"),
    ).toBeInTheDocument();
    expect(waiting).toHaveAttribute(
      "title",
      "Show only brands with a program waiting for review",
    );

    const paused = await frameNamed("Paused");
    expect(within(paused).getByText("2")).toBeInTheDocument();
    expect(within(paused).getByText("programs")).toBeInTheDocument();
    expect(
      within(paused).getByText("paused by the partner"),
    ).toBeInTheDocument();

    const notAllowed = await frameNamed("Cashback not allowed");
    expect(within(notAllowed).getByText("1")).toBeInTheDocument();
    expect(within(notAllowed).getByText("program")).toBeInTheDocument();
    expect(
      within(notAllowed).getByText("partner's rule · can't go live"),
    ).toBeInTheDocument();

    const inactive = await frameNamed("Inactive");
    expect(within(inactive).getByText("1")).toBeInTheDocument();
    expect(within(inactive).getByText("brand")).toBeInTheDocument();

    // The board's order: the program states, then Inactive.
    const frames = screen
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-pressed"));
    expect(frames).toEqual([waiting, paused, notAllowed, inactive]);
  });

  it.each([
    [
      "Waiting for review",
      "pending_review",
      "Brands with a program waiting for review in Thailand",
    ],
    ["Paused", "hidden_by_partner", "Brands with a paused program in Thailand"],
    [
      "Cashback not allowed",
      "cashback_not_allowed",
      "Brands with a program that does not allow cashback in Thailand",
    ],
  ])(
    "filters the list to %s from its frame, from page 1, and back",
    async (label, state, listName) => {
      answer([SHOPEE, LAZADA, BATA], 23);
      wrap(createElement(BrandsListPage));
      await screen.findByText("Showing 1 to 10 of 23 results");
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      await waitFor(() => expect(lastListCall()?.page).toBe(2));

      const frame = await frameNamed(label);
      fireEvent.click(frame);
      await waitFor(() =>
        expect(lastListCall()).toEqual({
          country: "TH",
          page: 1,
          limit: 10,
          state,
        }),
      );
      expect(frame).toHaveAttribute("aria-pressed", "true");
      expect(frame).toHaveAttribute("title", "Show all brands");
      expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
        state,
      );
      expect(
        screen.getByText(new RegExp(`^${listName}, A to Z`)),
      ).toBeInTheDocument();
      // The summary is the country's, whatever the list shows.
      expect(mocks.getBrandListSummary.mock.calls).toEqual([
        [{ country: "TH" }],
      ]);

      // A second press shows every brand again: page 1 with no filter, which
      // the app's client may serve from its cache rather than ask again.
      fireEvent.click(frame);
      expect(
        await screen.findByText(/^Thailand brands, A to Z/),
      ).toBeInTheDocument();
      expect(frame).toHaveAttribute("aria-pressed", "false");
      expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
    },
  );

  it("keeps one status choice: the Status filter and the frames pick the same thing", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    const status = screen.getByRole("combobox", { name: "Status" });
    expect(
      within(status)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "All statuses",
      "Live",
      "Inactive",
      "Waiting for review",
      "Paused",
      "Cashback not allowed",
    ]);

    fireEvent.change(status, { target: { value: "hidden_by_partner" } });
    await waitFor(() =>
      expect(lastListCall()).toEqual({
        country: "TH",
        page: 1,
        limit: 10,
        state: "hidden_by_partner",
      }),
    );
    expect(await frameNamed("Paused")).toHaveAttribute("aria-pressed", "true");

    // Live replaces the state: the API never gets both.
    fireEvent.change(status, { target: { value: "live" } });
    await waitFor(() =>
      expect(lastListCall()).toEqual({
        country: "TH",
        page: 1,
        limit: 10,
        status: "live",
      }),
    );
    expect(await frameNamed("Paused")).toHaveAttribute("aria-pressed", "false");

    // A frame replaces Live the same way.
    fireEvent.click(await frameNamed("Waiting for review"));
    await waitFor(() =>
      expect(lastListCall()).toEqual({
        country: "TH",
        page: 1,
        limit: 10,
        state: "pending_review",
      }),
    );
  });

  it("shows each country's brand count on its tab, and none for a country the summary did not count", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByText("9 live · 3 inactive");
    const nav = screen.getByRole("navigation", { name: "Country" });
    const tabs = within(nav).getAllByRole("link");
    expect(tabs.map((tab) => [tabName(tab), tabCount(tab)])).toEqual([
      ["Worldwide", "5"],
      ["Thailand", "128"],
      ["Singapore", "41"],
      ["Malaysia", "37"],
      ["Indonesia", "22"],
      // Not in the summary's items: no chip, never a made-up 0.
      ["Philippines", null],
    ]);

    fireEvent.click(
      within(nav).getByRole("button", { name: "More countries" }),
    );
    const menu = screen.getByRole("dialog", { name: "Pick a country" });
    const vietnam = within(menu).getByRole("link", { name: /^Vietnam/ });
    expect([tabName(vietnam), tabCount(vietnam)]).toEqual(["Vietnam", "15"]);
  });

  it("keeps the tab counts, but never the last country's frames, while another country's counts load", async () => {
    answer();
    const view = wrap(createElement(BrandsListPage));
    await screen.findByText("9 live · 3 inactive");

    mocks.getBrandListSummary.mockImplementation(
      async ({ country }: { country: string }) =>
        country === "SG" ? new Promise(() => {}) : summaryOf(),
    );
    mocks.searchParams = new URLSearchParams("country=SG");
    view.rerender(createElement(BrandsListPage));

    expect(await screen.findByText("Brands in Singapore")).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.getBrandListSummary).toHaveBeenLastCalledWith({
        country: "SG",
      }),
    );
    expect(screen.queryByText("9 live · 3 inactive")).not.toBeInTheDocument();
    expect(
      within(await frameNamed("Waiting for review")).getByText("—"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Counting brands" }),
    ).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Country" });
    const thailand = within(nav).getByRole("link", { name: /^Thailand/ });
    expect(tabCount(thailand)).toBe("128");
  });

  it("shows a refused count read in the server's words, with no Try again", async () => {
    answer();
    mocks.getBrandListSummary.mockRejectedValue(
      Object.assign(
        new Error("This record is outside your assigned markets."),
        { status: 403 },
      ),
    );
    wrap(createElement(BrandsListPage));
    const refusal = await screen.findByText(
      "This record is outside your assigned markets.",
    );
    expect(refusal).toHaveAttribute("role", "alert");
    expect(
      screen.queryByRole("button", { name: /^Waiting for review/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
    // The list still loads.
    expect(
      await screen.findByRole("table", { name: "Brands" }),
    ).toBeInTheDocument();
  });

  it("says the counts could not load, tries again, and lands focus on the counts", async () => {
    answer();
    mocks.getBrandListSummary
      .mockRejectedValueOnce(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      )
      .mockResolvedValue(summaryOf());
    wrap(createElement(BrandsListPage));
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load the brand counts"),
    ).toBeInTheDocument();
    expect(within(alert).getByText("Counts are resting")).toBeInTheDocument();

    const retry = within(alert).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByText("9 live · 3 inactive")).toBeInTheDocument();
    expect(mocks.getBrandListSummary).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("group", { name: "Counts in Thailand" }),
      ),
    );
  });

  it("moves focus to the refusal when Try again comes back refused", async () => {
    answer();
    mocks.getBrandListSummary
      .mockRejectedValueOnce(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      )
      .mockRejectedValue(
        Object.assign(
          new Error("This record is outside your assigned markets."),
          { status: 403 },
        ),
      );
    wrap(createElement(BrandsListPage));
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const refusal = await screen.findByText(
      "This record is outside your assigned markets.",
    );
    await waitFor(() => expect(document.activeElement).toBe(refusal));
  });

  it("reads the counts and the list again on every visit", async () => {
    answer();
    const client = makeTestQueryClient();
    const first = renderWithAppQueryClient(
      createElement(BrandsListPage),
      client,
    );
    await screen.findByText("9 live · 3 inactive");
    first.unmount();
    expect(mocks.getBrandListSummary).toHaveBeenCalledTimes(1);
    const listReads = listCalls().length;

    mocks.getBrandListSummary.mockResolvedValue(
      summaryOf({ ...COUNTS, brands_live: 10 }),
    );
    renderWithAppQueryClient(createElement(BrandsListPage), client);
    expect(await screen.findByText("10 live · 3 inactive")).toBeInTheDocument();
    expect(mocks.getBrandListSummary).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(listCalls().length).toBe(listReads + 1));
  });

  it("keeps the counts the server last gave when a later visit's read fails", async () => {
    answer();
    const client = makeTestQueryClient();
    const first = renderWithAppQueryClient(
      createElement(BrandsListPage),
      client,
    );
    await screen.findByText("9 live · 3 inactive");
    first.unmount();

    mocks.getBrandListSummary.mockRejectedValue(
      Object.assign(new Error("Counts are resting"), { status: 503 }),
    );
    renderWithAppQueryClient(createElement(BrandsListPage), client);
    await waitFor(() =>
      expect(mocks.getBrandListSummary).toHaveBeenCalledTimes(2),
    );
    await act(async () => {});
    expect(screen.getByText("9 live · 3 inactive")).toBeInTheDocument();
    expect(
      screen.queryByText("Could not load the brand counts"),
    ).not.toBeInTheDocument();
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
    expect(
      await screen.findByText(/^Thailand brands, A to Z/),
    ).toBeInTheDocument();
    expect(frame).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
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
    mocks.getBrandListSummary.mockResolvedValue(summaryOf());
    mocks.getBrandPages.mockImplementation(async () => {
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
    expect(mocks.getBrandListSummary).toHaveBeenCalledWith({ country: "SG" });
    expect(screen.getByText("Brands in Singapore")).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Country" });
    const tabs = within(nav).getAllByRole("link");
    expect(tabs.map(tabName)).toEqual([
      "Worldwide",
      "Thailand",
      "Singapore",
      "Malaysia",
      "Indonesia",
      "Philippines",
    ]);
    expect(tabs[0]).toHaveAttribute("href", "/brands?country=GLOBAL");
    expect(
      within(nav).getByRole("link", { name: /^Singapore/ }),
    ).toHaveAttribute("aria-current", "page");

    const more = within(nav).getByRole("button", { name: "More countries" });
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("dialog", { name: "Pick a country" });
    expect(
      within(menu).getByRole("link", { name: /^Vietnam/ }),
    ).toHaveAttribute("href", "/brands?country=VN");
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
    expect(mocks.getBrandListSummary).toHaveBeenCalledWith({ country: "TH" });
    expect(mocks.getBrandListSummary).not.toHaveBeenCalledWith({
      country: "GLOBAL",
    });
    const nav = screen.getByRole("navigation", { name: "Country" });
    expect(within(nav).getAllByRole("link").map(tabName)).toEqual([
      "Thailand",
      "Singapore",
    ]);
    expect(within(nav).queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Group links" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "All tracking links" }),
    ).toHaveAttribute("href", "/brands?view=links");
  });

  it("asks for no counts when the admin has no country", async () => {
    mocks.countrySet = [];
    answer();
    wrap(createElement(BrandsListPage));
    expect(await screen.findByText("No country to show")).toBeInTheDocument();
    await act(async () => {});
    expect(mocks.getBrandListSummary).not.toHaveBeenCalled();
    expect(mocks.getBrandPages).not.toHaveBeenCalled();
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
    expect(mocks.getBrandListSummary).not.toHaveBeenCalled();
  });
});
