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
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import type {
  AdminV2BrandListCounts,
  AdminV2BrandListSummary,
  AdminV2SummaryResponse,
} from "@gogocash/contracts";
import { formatDateTimeLine } from "@/redesign/format";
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
  countrySet: "all" as "all" | string[],
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getBrandPages: mocks.getBrandPages },
}));

vi.mock("@/lib/api/adminV2BrandsMarketingApi", () => ({
  getBrandListSummary: mocks.getBrandListSummary,
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: mocks.countrySet,
    apiRole: mocks.apiRole,
  }),
}));

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import { address, lagAddress, startAt } from "../testing/addressHistory";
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
  const limit = query.limit ?? 25;
  return {
    data: rows,
    page: query.page ?? 1,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  };
}

/**
 * One country's frames as `GET /admin/brand-pages/summary` answers them. Every
 * count differs from every other, so a frame that reads the wrong field shows
 * the wrong number (review r1, L2).
 */
const COUNTS: AdminV2BrandListCounts = {
  brands_live: 9,
  brands_inactive: 3,
  programs_live: 14,
  programs_inactive: 5,
  programs_hidden_by_partner: 2,
  programs_pending_review: 4,
  programs_rejected: 6,
  programs_cashback_not_allowed: 7,
};

/** When the summary above was counted. */
const AS_OF = "2026-11-06T05:00:00.000Z";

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
  asOf: string = AS_OF,
): AdminV2SummaryResponse<AdminV2BrandListSummary> {
  return {
    summary: { counts, totals: {}, items, asOf },
  };
}

/** A read the test answers when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const refusal = () =>
  Object.assign(new Error("This record is outside your assigned markets."), {
    status: 403,
  });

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
/** The count the chip after a country's name shows, or null with no chip. */
const tabCount = (link: HTMLElement) => {
  // The current tab's gliding underline is decorative (aria-hidden), not a count.
  const chip = [...link.childNodes].filter(
    (node) =>
      !(node instanceof HTMLElement && node.hasAttribute("aria-hidden")),
  )[1];
  if (!chip) return null;
  return [...chip.childNodes]
    .filter(
      (node) => !(node instanceof HTMLElement && node.matches(".sr-only")),
    )
    .map((node) => node.textContent)
    .join("");
};
/** The address the admin moves to, as a link or Back does. */
function goTo(search: string) {
  act(() => {
    window.history.pushState(
      null,
      "",
      search ? `/brands?${search}` : "/brands",
    );
  });
}

/** A big totals frame by its label. */
const totalFrame = (label: string) => {
  const frame = screen.getByText(label).parentElement;
  if (!frame) throw new Error(`No frame for ${label}`);
  return frame;
};

beforeEach(() => {
  mocks.getBrandPages.mockReset();
  mocks.getBrandListSummary.mockReset();
  startAt("/brands");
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
    const programs = totalFrame("Programs in Thailand");
    expect(within(programs).getByText("—")).toBeInTheDocument();
    expect(within(programs).queryByText("0")).not.toBeInTheDocument();
    expect(
      within(programs).getByRole("img", { name: "Counting programs" }),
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
    expect(lastListCall()).toEqual({ country: "TH", page: 1, limit: 25 });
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
    expect(listCalls()).toEqual([{ country: "TH", page: 1, limit: 25 }]);
  });

  it("draws Programs in the country from every program state, with rejected and cashback not allowed as inactive", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByText("9 live · 3 inactive");
    const programs = totalFrame("Programs in Thailand");
    // 14 live + 4 waiting + 2 paused + 5 inactive + 6 rejected + 7 not allowed.
    expect(within(programs).getByText("38")).toBeInTheDocument();
    expect(within(programs).getByText("programs")).toBeInTheDocument();
    expect(
      within(programs).getByText(
        "14 live · 4 waiting · 2 paused · 18 inactive",
      ),
    ).toBeInTheDocument();
    expect(
      within(programs).getByRole("img", {
        name: "Live 14, waiting for review 4, paused 2, inactive 18",
      }),
    ).toBeInTheDocument();
    // The board's order: brands first, then programs.
    expect(
      screen
        .getAllByText(/^(Brands|Programs) in Thailand$/)
        .map((label) => label.textContent),
    ).toEqual(["Brands in Thailand", "Programs in Thailand"]);
  });

  it("says brand and program for one, and leaves a part that is 0 out of the programs line", async () => {
    answer();
    mocks.getBrandListSummary.mockResolvedValue(
      summaryOf({
        brands_live: 1,
        brands_inactive: 0,
        programs_live: 1,
        programs_inactive: 0,
        programs_hidden_by_partner: 0,
        programs_pending_review: 0,
        programs_rejected: 0,
        programs_cashback_not_allowed: 0,
      }),
    );
    wrap(createElement(BrandsListPage));
    await screen.findByText("1 live · 0 inactive");
    const brands = totalFrame("Brands in Thailand");
    expect(within(brands).getByText("1")).toBeInTheDocument();
    expect(within(brands).getByText("brand")).toBeInTheDocument();
    const programs = totalFrame("Programs in Thailand");
    expect(within(programs).getByText("1")).toBeInTheDocument();
    expect(within(programs).getByText("program")).toBeInTheDocument();
    expect(within(programs).getByText("1 live")).toBeInTheDocument();
    const inactive = await frameNamed("Inactive");
    expect(within(inactive).getByText("0")).toBeInTheDocument();
    expect(within(inactive).getByText("brands")).toBeInTheDocument();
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
      "Show only brands with a program waiting for review",
    ],
    [
      "Paused",
      "hidden_by_partner",
      "Brands with a paused program in Thailand",
      "Show only brands with a paused program",
    ],
    [
      "Cashback not allowed",
      "cashback_not_allowed",
      "Brands with a program that does not allow cashback in Thailand",
      "Show only brands with a program that does not allow cashback",
    ],
  ])(
    "filters the list to %s from its frame, from page 1, and back",
    async (label, state, listName, title) => {
      answer([SHOPEE, LAZADA, BATA], 60);
      wrap(createElement(BrandsListPage));
      await screen.findByText("Showing 1 to 25 of 60 results");
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      await waitFor(() => expect(lastListCall()?.page).toBe(2));

      const frame = await frameNamed(label);
      expect(frame).toHaveAttribute("title", title);
      fireEvent.click(frame);
      await waitFor(() =>
        expect(lastListCall()).toEqual({
          country: "TH",
          page: 1,
          limit: 25,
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
        limit: 25,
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
        limit: 25,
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
        limit: 25,
        state: "pending_review",
      }),
    );
  });

  it.each(["pending_review", "hidden_by_partner", "cashback_not_allowed"])(
    "goes back to page 1 when the Status filter picks %s",
    async (state) => {
      answer([SHOPEE, LAZADA, BATA], 60);
      wrap(createElement(BrandsListPage));
      await screen.findByText("Showing 1 to 25 of 60 results");
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      await waitFor(() => expect(lastListCall()?.page).toBe(2));

      fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
        target: { value: state },
      });
      await waitFor(() =>
        expect(lastListCall()).toEqual({
          country: "TH",
          page: 1,
          limit: 25,
          state,
        }),
      );
    },
  );

  it("shows each country's brand count on its tab, and none for a country the summary did not count", async () => {
    answer();
    mocks.getBrandListSummary.mockResolvedValue(
      summaryOf(COUNTS, { ...ITEMS, ID: { counts: { brands: 1 } } }),
    );
    wrap(createElement(BrandsListPage));
    await screen.findByText("9 live · 3 inactive");
    const nav = screen.getByRole("navigation", { name: "Country" });
    const tabs = within(nav).getAllByRole("link");
    expect(tabs.map((tab) => [tabName(tab), tabCount(tab)])).toEqual([
      ["Worldwide", "5"],
      ["Thailand", "128"],
      ["Singapore", "41"],
      ["Malaysia", "37"],
      ["Indonesia", "1"],
      // Not in the summary's items: no chip, never a made-up 0.
      ["Philippines", null],
    ]);
    // A screen reader hears what the number counts (review r1, L4).
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Worldwide, 5 brands",
      "Thailand, 128 brands",
      "Singapore, 41 brands",
      "Malaysia, 37 brands",
      "Indonesia, 1 brand",
      "Philippines",
    ]);
    // The name computation puts a space before the comma (happy-dom, and
    // Playwright's snapshot in Chromium); either way the unit is read out.
    expect(
      within(nav).getByRole("link", { name: /^Thailand ?, 128 brands$/ }),
    ).toHaveAttribute("aria-current", "page");

    fireEvent.click(
      within(nav).getByRole("button", { name: "More countries" }),
    );
    const menu = screen.getByRole("dialog", { name: "Pick a country" });
    const vietnam = within(menu).getByRole("link", { name: /^Vietnam/ });
    expect([tabName(vietnam), tabCount(vietnam)]).toEqual(["Vietnam", "15"]);
    expect(vietnam).toHaveTextContent("Vietnam, 15 brands");
  });

  it("keeps the tab counts, but never the last country's frames, while another country's counts load", async () => {
    answer();
    const view = wrap(createElement(BrandsListPage));
    await screen.findByText("9 live · 3 inactive");

    mocks.getBrandListSummary.mockImplementation(
      async ({ country }: { country: string }) =>
        country === "SG" ? new Promise(() => {}) : summaryOf(),
    );
    goTo("country=SG");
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

  it("reads the counts again when the admin comes back to a country's tab", async () => {
    answer();
    const view = wrap(createElement(BrandsListPage));
    await screen.findByText("9 live · 3 inactive");

    goTo("country=SG");
    view.rerender(createElement(BrandsListPage));
    expect(await screen.findByText("Brands in Singapore")).toBeInTheDocument();
    expect(await screen.findByText("9 live · 3 inactive")).toBeInTheDocument();

    // Back on Thailand within the app's 2 minute staleTime (review r1, L1):
    // the list is read again, so the counts are too.
    mocks.getBrandListSummary.mockResolvedValue(
      summaryOf({ ...COUNTS, brands_live: 10 }),
    );
    goTo("country=TH");
    view.rerender(createElement(BrandsListPage));
    expect(await screen.findByText("10 live · 3 inactive")).toBeInTheDocument();
    expect(
      mocks.getBrandListSummary.mock.calls.map(([query]) => query),
    ).toEqual([{ country: "TH" }, { country: "SG" }, { country: "TH" }]);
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
    const group = screen.getByRole("group", { name: "Counts in Thailand" });
    await waitFor(() => expect(document.activeElement).toBe(group));
    // A browser focuses a div only with a tabindex (review r1, L2).
    expect(group).toHaveAttribute("tabindex", "-1");
  });

  it("leaves focus where the admin moved it when the retried counts land", async () => {
    answer();
    const later = deferred<AdminV2SummaryResponse<AdminV2BrandListSummary>>();
    mocks.getBrandListSummary
      .mockRejectedValueOnce(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      )
      .mockReturnValueOnce(later.promise);
    wrap(createElement(BrandsListPage));
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const search = screen.getByRole("searchbox", { name: "Search brands" });
    search.focus();

    await act(async () => later.resolve(summaryOf()));
    expect(await screen.findByText("9 live · 3 inactive")).toBeInTheDocument();
    await act(async () => {});
    expect(document.activeElement).toBe(search);
  });

  it("moves focus only for the Try again that was pressed", async () => {
    answer();
    mocks.getBrandListSummary
      .mockRejectedValueOnce(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      )
      .mockResolvedValue(summaryOf());
    const view = wrap(createElement(BrandsListPage));
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const group = await screen.findByRole("group", {
      name: "Counts in Thailand",
    });
    await waitFor(() => expect(document.activeElement).toBe(group));
    group.blur();
    expect(document.activeElement).toBe(document.body);

    // Later re-reads nobody pressed for: one fails, the next lands.
    mocks.getBrandListSummary.mockRejectedValueOnce(
      Object.assign(new Error("Counts are resting"), { status: 503 }),
    );
    await act(async () => {
      await view.client.refetchQueries({ queryKey: ["brand-pages"] });
    });
    expect(await within(group).findByRole("alert")).toHaveTextContent(
      "Could not refresh the counts.",
    );
    await act(async () => {
      await view.client.refetchQueries({ queryKey: ["brand-pages"] });
    });
    await waitFor(() =>
      expect(within(group).queryByRole("alert")).not.toBeInTheDocument(),
    );
    await act(async () => {});
    expect(document.activeElement).toBe(document.body);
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

  /** A first visit that counted, then a second visit on the same cache. */
  async function revisit(second: () => void, asOf: string = AS_OF) {
    answer();
    mocks.getBrandListSummary.mockResolvedValue(summaryOf(COUNTS, ITEMS, asOf));
    const client = makeTestQueryClient();
    const first = renderWithAppQueryClient(
      createElement(BrandsListPage),
      client,
    );
    await screen.findByText("9 live · 3 inactive");
    first.unmount();
    second();
    renderWithAppQueryClient(createElement(BrandsListPage), client);
    return screen.getByRole("group", { name: "Counts in Thailand" });
  }

  it("keeps the counts the server last gave, and says when they are from, when a later visit's read fails", async () => {
    const group = await revisit(() =>
      mocks.getBrandListSummary.mockRejectedValue(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      ),
    );
    const stale = await within(group).findByRole("alert");
    expect(stale).toHaveTextContent(
      `Could not refresh the counts. These are from ${formatDateTimeLine(AS_OF)}. Counts are resting`,
    );
    // The last counts and tab chips stay, marked as old (review r1, M1).
    expect(within(group).getByText("9 live · 3 inactive")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Country" });
    expect(tabCount(within(nav).getByRole("link", { name: /^Thailand/ }))).toBe(
      "128",
    );
    expect(
      screen.queryByText("Could not load the brand counts"),
    ).not.toBeInTheDocument();

    // Try again counts the same numbers anew: the line goes, and focus lands
    // on the counts, since the pressed button went with it.
    mocks.getBrandListSummary.mockResolvedValue(
      summaryOf(COUNTS, ITEMS, "2026-11-06T05:30:00.000Z"),
    );
    const retry = within(group).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(within(group).queryByRole("alert")).not.toBeInTheDocument(),
    );
    expect(within(group).getByText("9 live · 3 inactive")).toBeInTheDocument();
    expect(mocks.getBrandListSummary).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(document.activeElement).toBe(group));
  });

  it("says it again, and keeps focus on Try again, when Try again on old counts fails again", async () => {
    const group = await revisit(() =>
      mocks.getBrandListSummary.mockRejectedValue(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      ),
    );
    const first = await within(group).findByRole("alert");
    const retry = within(group).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(within(group).getByRole("alert")).not.toBe(first),
    );
    // A new alert node is read out again; the button stays, with focus.
    expect(within(group).getByRole("alert")).toHaveTextContent(
      "Could not refresh the counts.",
    );
    expect(document.activeElement).toBe(retry);
    expect(within(group).getByText("9 live · 3 inactive")).toBeInTheDocument();
  });

  it("sends one re-read when Try again on old counts is pressed twice", async () => {
    const group = await revisit(() =>
      mocks.getBrandListSummary.mockRejectedValue(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      ),
    );
    await within(group).findByRole("alert");
    const calls = mocks.getBrandListSummary.mock.calls.length;
    const later = deferred<AdminV2SummaryResponse<AdminV2BrandListSummary>>();
    mocks.getBrandListSummary.mockReturnValue(later.promise);
    const retry = within(group).getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(retry);
    await act(async () => later.resolve(summaryOf()));
    await waitFor(() =>
      expect(within(group).queryByRole("alert")).not.toBeInTheDocument(),
    );
    expect(mocks.getBrandListSummary.mock.calls.length).toBe(calls + 1);
  });

  it("drops the counts the server last gave when a later visit's read is refused", async () => {
    const group = await revisit(() =>
      mocks.getBrandListSummary.mockRejectedValue(refusal()),
    );
    const words = await within(group).findByText(
      "This record is outside your assigned markets.",
    );
    expect(words).toHaveAttribute("role", "alert");
    expect(screen.queryByText("9 live · 3 inactive")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Waiting for review/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
    // The tab counts came from the same refused read.
    const nav = screen.getByRole("navigation", { name: "Country" });
    expect(within(nav).getAllByRole("link").map(tabCount)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
    // The list still loads.
    expect(
      await screen.findByRole("table", { name: "Brands" }),
    ).toBeInTheDocument();
  });

  it("moves focus to the refusal when Try again on old counts comes back refused", async () => {
    const group = await revisit(() =>
      mocks.getBrandListSummary.mockRejectedValue(
        Object.assign(new Error("Counts are resting"), { status: 503 }),
      ),
    );
    await within(group).findByRole("alert");
    mocks.getBrandListSummary.mockRejectedValue(refusal());
    const retry = within(group).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const words = await within(group).findByText(
      "This record is outside your assigned markets.",
    );
    await waitFor(() => expect(document.activeElement).toBe(words));
    expect(screen.queryByText("9 live · 3 inactive")).not.toBeInTheDocument();
  });

  it("keeps the tab counts dropped while another country's counts load after a refused re-read (review r2, L1)", async () => {
    answer();
    const client = makeTestQueryClient();
    const first = renderWithAppQueryClient(
      createElement(BrandsListPage),
      client,
    );
    await screen.findByText("9 live · 3 inactive");
    first.unmount();

    mocks.getBrandListSummary.mockRejectedValue(refusal());
    const second = renderWithAppQueryClient(
      createElement(BrandsListPage),
      client,
    );
    await screen.findByText("This record is outside your assigned markets.");

    mocks.getBrandListSummary.mockImplementation(
      async ({ country }: { country: string }) =>
        country === "SG" ? new Promise(() => {}) : Promise.reject(refusal()),
    );
    goTo("country=SG");
    second.rerender(createElement(BrandsListPage));
    expect(await screen.findByText("Brands in Singapore")).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.getBrandListSummary).toHaveBeenLastCalledWith({
        country: "SG",
      }),
    );
    const nav = screen.getByRole("navigation", { name: "Country" });
    expect(within(nav).getAllByRole("link").map(tabCount)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("says the counts may be out of date, not from a date, when the time of the last counts cannot be read (review r2, X18)", async () => {
    const group = await revisit(
      () =>
        mocks.getBrandListSummary.mockRejectedValue(
          Object.assign(new Error("Counts are resting"), { status: 503 }),
        ),
      "not a date",
    );
    const stale = await within(group).findByRole("alert");
    expect(stale).toHaveTextContent(
      "Could not refresh the counts. They may be out of date. Counts are resting",
    );
    expect(stale).not.toHaveTextContent("These are from");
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
        limit: 25,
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
        limit: 25,
        status: "live",
        multi: "true",
        search: "shopee",
      }),
    );
  });

  it("pages through the API and resets to page 1 when the page size changes", async () => {
    answer([SHOPEE, LAZADA, BATA], 60);
    wrap(createElement(BrandsListPage));
    await screen.findByText("Showing 1 to 25 of 60 results");
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListCall()?.page).toBe(2));

    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(lastListCall()).toEqual({ country: "TH", page: 1, limit: 50 }),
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
    // Could not load draws the warning triangle (#5739 I2).
    expect(alert.querySelector("svg path")?.getAttribute("d")).toBe(
      FRAME_ICON_PATHS.warning,
    );

    const before = listCalls().length;
    answer();
    await act(async () => {});
    const retry = within(alert).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await screen.findByRole("table", { name: "Brands" });
    expect(listCalls().length).toBeGreaterThan(before);
    // The pressed button went with the error, so focus lands on the list.
    const heading = screen.getByRole("heading", { name: "Brands", level: 2 });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // A browser focuses a heading only with a tabindex.
    expect(heading).toHaveAttribute("tabindex", "-1");
  });

  it("shows a refused list read in the server's words, with no Try again", async () => {
    mocks.getBrandListSummary.mockResolvedValue(summaryOf());
    mocks.getBrandPages.mockRejectedValue(refusal());
    wrap(createElement(BrandsListPage));
    const words = await screen.findByText(
      "This record is outside your assigned markets.",
    );
    expect(words).toHaveAttribute("role", "alert");
    expect(
      screen.queryByText("The brands could not be loaded"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
    // The counts still load.
    expect(await screen.findByText("9 live · 3 inactive")).toBeInTheDocument();
  });

  it("moves focus to the list's refusal when its Try again comes back refused", async () => {
    mocks.getBrandListSummary.mockResolvedValue(summaryOf());
    mocks.getBrandPages
      .mockRejectedValueOnce(
        Object.assign(new Error("Brand pages are resting"), { status: 503 }),
      )
      .mockRejectedValue(refusal());
    wrap(createElement(BrandsListPage));
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const words = await screen.findByText(
      "This record is outside your assigned markets.",
    );
    await waitFor(() => expect(document.activeElement).toBe(words));
  });

  it("sends one re-read when the list's Try again is pressed twice after a failed re-read (review r2, L2)", async () => {
    answer();
    const client = makeTestQueryClient();
    const first = renderWithAppQueryClient(
      createElement(BrandsListPage),
      client,
    );
    await screen.findByRole("table", { name: "Brands" });
    first.unmount();

    mocks.getBrandPages.mockRejectedValueOnce(
      Object.assign(new Error("Brand pages are resting"), { status: 503 }),
    );
    renderWithAppQueryClient(createElement(BrandsListPage), client);
    const retry = await screen.findByRole("button", { name: "Try again" });
    const calls = listCalls().length;
    const later = deferred<BrandPagesResponse>();
    mocks.getBrandPages.mockReturnValue(later.promise);
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(retry);
    await act(async () => later.resolve(page([SHOPEE, LAZADA, BATA], 3)));
    await screen.findByRole("table", { name: "Brands" });
    expect(listCalls().length).toBe(calls + 1);
  });

  it("moves focus to the list's heading when Try again on a failed re-read brings the brands back (review r2, X20)", async () => {
    answer();
    const client = makeTestQueryClient();
    const first = renderWithAppQueryClient(
      createElement(BrandsListPage),
      client,
    );
    await screen.findByRole("table", { name: "Brands" });
    first.unmount();

    mocks.getBrandPages.mockRejectedValueOnce(
      Object.assign(new Error("Brand pages are resting"), { status: 503 }),
    );
    renderWithAppQueryClient(createElement(BrandsListPage), client);
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    await screen.findByRole("table", { name: "Brands" });
    const heading = screen.getByRole("heading", { name: "Brands", level: 2 });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("a filtered empty list offers Clear filters, which empties the search and the Status filter; an unfiltered one does not", async () => {
    answer([], 0);
    wrap(createElement(BrandsListPage));
    await screen.findByText("No brands in Thailand yet");
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search brands" }), {
      target: { value: "zalora" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "inactive" },
    });
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    clear.focus();
    fireEvent.click(clear);
    expect(
      screen.getByRole("searchbox", { name: "Search brands" }),
    ).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
    expect(
      await screen.findByText("No brands in Thailand yet"),
    ).toBeInTheDocument();
    // The button left with the empty box; focus went to the filter row
    // (#5812 review L2).
    expect(document.activeElement).not.toBe(document.body);
    expect(
      screen.getByRole("search", { name: "Search brands" }),
    ).toContainElement(document.activeElement as HTMLElement);
  });

  it("Clear filters puts the search, Status and Programs back, and the read after it carries none of them (#5812 review r2, M1)", async () => {
    answer([], 0);
    wrap(createElement(BrandsListPage));
    await screen.findByText("No brands in Thailand yet");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search brands" }), {
      target: { value: "zalora" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "inactive" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Programs" }), {
      target: { value: "multi" },
    });
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({
        status: "inactive",
        multi: "true",
        search: "zalora",
      }),
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    const readsBefore = listCalls().length;
    fireEvent.click(clear);
    expect(screen.getByRole("combobox", { name: "Programs" })).toHaveValue("");
    expect(
      await screen.findByText("No brands in Thailand yet"),
    ).toBeInTheDocument();
    // The unfiltered list may come from the cache; no read after the click
    // carries a filter.
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const query of listCalls().slice(readsBefore)) {
      expect(query).toEqual({ country: "TH", page: 1, limit: 25 });
    }
  });

  // The list keeps the last answer while the next loads. When the app's cache
  // no longer holds the unfiltered list (30 minutes on, or another size), the
  // last answer after Clear filters is the filtered one: its emptiness is not
  // this list's, so the loading rows show (#5812 review r3, M1).
  it("Clear filters when the unfiltered list is no longer cached > the loading rows while it reads, never 'No brands in Thailand yet' (#5812 review r3, M1)", async () => {
    const unfiltered = deferred<BrandPagesResponse>();
    let held = false;
    mocks.getBrandPages.mockImplementation(async (query: BrandPagesQuery) =>
      query.search
        ? page([], 0, query)
        : held
          ? unfiltered.promise
          : page([SHOPEE, LAZADA, BATA], 3, query),
    );
    mocks.getBrandListSummary.mockResolvedValue(summaryOf());
    const { client } = wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search brands" }), {
      target: { value: "zalora" },
    });
    await screen.findByText('No brands match "zalora" in Thailand');
    // The app's cache has let the unfiltered answer go.
    client.removeQueries({
      predicate: (query) =>
        query.queryKey[0] === "brand-pages" &&
        query.queryKey[1] === "list" &&
        !(query.queryKey[2] as BrandPagesQuery).search,
    });
    held = true;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(lastListCall()).toEqual({ country: "TH", page: 1, limit: 25 }),
    );
    expect(screen.queryByText("No brands in Thailand yet")).toBeNull();
    expect(screen.queryByText(/^No brands match/)).toBeNull();
    expect(screen.getByRole("table", { name: "Loading brands" })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => unfiltered.resolve(page([SHOPEE], 1)));
    expect(await screen.findByRole("table", { name: "Brands" })).toBeTruthy();
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered, never Create brand (#5812 review r2, M1).
  it.each([
    [
      "a search",
      "searchbox",
      "Search brands",
      "zalora",
      'No brands match "zalora" in Thailand',
    ],
    [
      "a Status",
      "combobox",
      "Status",
      "inactive",
      "No brands match these filters in Thailand",
    ],
    [
      "Programs",
      "combobox",
      "Programs",
      "multi",
      "No brands match these filters in Thailand",
    ],
  ] as const)(
    "a list filtered only by %s that finds nothing offers Clear filters",
    async (_label, role, name, value, words) => {
      answer([], 0);
      wrap(createElement(BrandsListPage));
      await screen.findByText("No brands in Thailand yet");
      fireEvent.change(screen.getByRole(role, { name }), {
        target: { value },
      });
      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeInTheDocument();
    },
  );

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
    goTo("country=sg");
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
    goTo("country=VN");
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    expect(lastListCall()?.country).toBe("VN");
    expect(screen.getByRole("button", { name: "Vietnam" })).toBeInTheDocument();
  });

  it("gives a country admin only their own countries and hides Group links", async () => {
    mocks.countrySet = ["SG", "TH"];
    mocks.apiRole = "admin";
    goTo("country=GLOBAL");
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
    goTo(search);
    wrap(createElement(BrandsRoute, { legacy }));
    expect(screen.getByText("Today's Brands page")).toBeInTheDocument();
    expect(mocks.getBrandPages).not.toHaveBeenCalled();
    expect(mocks.getBrandListSummary).not.toHaveBeenCalled();
  });
});

describe("redesign Brands list below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each brand as a card with its status, main link, rate and Open link", async () => {
    answer();
    wrap(createElement(BrandsListPage));
    await screen.findByRole("list", { name: "Brands" });
    const cards = expectCards("Brands", "Shopee TH");
    expect(cards).toHaveLength(3);
    const shopee = cards[0];
    expectCardParts(shopee, {
      status: "Live",
      facts: ["Programs", "Main link", "Customers see"],
      folded: ["Brand"],
      action: "Open Shopee TH",
    });
    expect(within(shopee).getByText("2 programs")).toBeInTheDocument();
    expect(within(shopee).getByText("4.00%")).toBeInTheDocument();
    expect(
      within(shopee).getByRole("link", { name: "Open Shopee TH" }),
    ).toHaveAttribute("href", "/brands/brand/brand-shopee/TH");
    expect(
      within(cards[1]).getByText("Pick one of 2 programs"),
    ).toBeInTheDocument();
    expectCardParts(cards[2], { status: "Inactive", action: "Open Bata TH" });
    expect(
      within(cards[2]).getByRole("link", { name: "Open Bata TH" }),
    ).toHaveAttribute("href", "/brands/bata-offer");
  });
});

describe("Brands keeps its view in the address (#5707 S13, 1B)", () => {
  const search = () => screen.getByRole("searchbox", { name: "Search brands" });
  const statusSelect = () => screen.getByRole("combobox", { name: "Status" });

  it("a deep link restores the status, Programs, the page and the size, and keeps the country", async () => {
    answer([SHOPEE, LAZADA, BATA], 60);
    startAt("/brands?country=SG&state=live&programs=multi&page=2&size=10");
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    expect(statusSelect()).toHaveValue("live");
    expect(screen.getByRole("combobox", { name: "Programs" })).toHaveValue(
      "multi",
    );
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("10");
    await waitFor(() =>
      expect(lastListCall()).toEqual({
        country: "SG",
        page: 2,
        limit: 10,
        status: "live",
        multi: "true",
      }),
    );
    expect(address()).toBe(
      "/brands?country=SG&state=live&programs=multi&page=2&size=10",
    );
  });

  it("a frame state word restores its frame", async () => {
    answer();
    startAt("/brands?state=pending_review");
    wrap(createElement(BrandsListPage));
    expect(await frameNamed("Waiting for review")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() => expect(lastListCall()?.state).toBe("pending_review"));
  });

  it("the choices rewrite this entry: Status, a frame, Programs, Next and Show, and Show 25 is never written", async () => {
    answer([SHOPEE, LAZADA, BATA], 60);
    wrap(createElement(BrandsListPage));
    await screen.findByText("Showing 1 to 25 of 60 results");
    await act(async () => {});
    const before = window.history.length;

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/brands?page=2"));
    fireEvent.change(statusSelect(), { target: { value: "inactive" } });
    await waitFor(() => expect(address()).toBe("/brands?state=inactive"));
    fireEvent.click(await frameNamed("Paused"));
    await waitFor(() =>
      expect(address()).toBe("/brands?state=hidden_by_partner"),
    );
    fireEvent.click(await frameNamed("Paused"));
    await waitFor(() => expect(address()).toBe("/brands"));
    fireEvent.change(screen.getByRole("combobox", { name: "Programs" }), {
      target: { value: "multi" },
    });
    await waitFor(() => expect(address()).toBe("/brands?programs=multi"));
    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(address()).toBe("/brands?programs=multi&size=50"),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), {
      target: { value: "25" },
    });
    await waitFor(() => expect(address()).toBe("/brands?programs=multi"));
    expect(window.history.length).toBe(before);
  });

  it("a search is never written to the address", async () => {
    answer();
    startAt("/brands?state=live&kept=1");
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    fireEvent.change(search(), { target: { value: "Shopee Somchai" } });
    await waitFor(() => expect(lastListCall()?.search).toBe("Shopee Somchai"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/brands?state=live&kept=1");
    expect(address()).not.toContain("Shopee");
  });

  it("a search typed on page 2 asks for page 1 of the new search on its first read", async () => {
    answer([SHOPEE, LAZADA, BATA], 60);
    startAt("/brands?page=2");
    wrap(createElement(BrandsListPage));
    await waitFor(() => expect(lastListCall()?.page).toBe(2));
    lagAddress();
    mocks.getBrandPages.mockClear();
    fireEvent.change(search(), { target: { value: "shop" } });
    await waitFor(() => expect(lastListCall()?.search).toBe("shop"));
    expect(listCalls().map((query) => query.page)).toEqual([1]);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/brands");
  });

  it("Next after a search asks for page 2 of that search", async () => {
    answer([SHOPEE, LAZADA, BATA], 60);
    wrap(createElement(BrandsListPage));
    await screen.findByText("Showing 1 to 25 of 60 results");
    fireEvent.change(search(), { target: { value: "shop" } });
    await waitFor(() => expect(lastListCall()?.search).toBe("shop"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(lastListCall()).toEqual({
        country: "TH",
        page: 2,
        limit: 25,
        search: "shop",
      }),
    );
    expect(address()).toBe("/brands?page=2");
  });

  it("strips a bad state, programs and size, and keeps the country and other keys", async () => {
    answer();
    startAt("/brands?country=SG&state=bad&programs=yes&size=15&page=1&kept=1");
    wrap(createElement(BrandsListPage));
    await waitFor(() => expect(address()).toBe("/brands?country=SG&kept=1"));
    expect(statusSelect()).toHaveValue("");
    await waitFor(() =>
      expect(lastListCall()).toEqual({ country: "SG", page: 1, limit: 25 }),
    );
  });

  it("a deep link past the last page steps back to page 1", async () => {
    mocks.getBrandListSummary.mockResolvedValue(summaryOf());
    mocks.getBrandPages.mockImplementation(async (query: BrandPagesQuery) =>
      query.page === 1 ? page([SHOPEE], 1, query) : page([], 1, query),
    );
    startAt("/brands?page=5&kept=1");
    wrap(createElement(BrandsListPage));
    await waitFor(() => expect(address()).toBe("/brands?kept=1"));
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);
  });

  it("Clear filters drops the status, Programs and the search, and keeps the country", async () => {
    answer();
    startAt("/brands?country=SG&state=live&programs=multi&kept=1");
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    mocks.getBrandPages.mockImplementation(async (query: BrandPagesQuery) =>
      page(query.search ? [] : [SHOPEE], query.search ? 0 : 1, query),
    );
    fireEvent.change(search(), { target: { value: "no-such-brand" } });
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() => expect(address()).toBe("/brands?country=SG&kept=1"));
    expect(search()).toHaveValue("");
    expect(statusSelect()).toHaveValue("");
  });

  it("another country's tab links to its own address, with none of the filters", async () => {
    answer();
    startAt("/brands?country=TH&state=live&programs=multi&page=2&size=10");
    wrap(createElement(BrandsListPage));
    await screen.findByRole("table", { name: "Brands" });
    const nav = screen.getByRole("navigation", { name: "Country" });
    expect(
      within(nav).getByRole("link", { name: /^Singapore/ }),
    ).toHaveAttribute("href", "/brands?country=SG");
  });
});
