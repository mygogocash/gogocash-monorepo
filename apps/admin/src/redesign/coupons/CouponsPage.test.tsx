// @vitest-environment happy-dom
/**
 * Coupons redesign (#4237): one render test per drawn state 1A–1G,
 * plus viewer gate.
 */
import React from "react";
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
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CouponSubmitPayload } from "@/lib/couponSubmitPayload";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

const api = vi.hoisted(() => ({
  listCoupons: vi.fn(),
  saveCoupon: vi.fn(),
  deleteCoupon: vi.fn(),
  loadCouponNumbers: vi.fn(),
  recordUse: vi.fn(),
}));

const offers = vi.hoisted(() => ({
  fetchOffersList: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("./couponApi", () => ({
  listCoupons: api.listCoupons,
  saveCoupon: api.saveCoupon,
  deleteCoupon: api.deleteCoupon,
  loadCouponNumbers: api.loadCouponNumbers,
  recordUse: api.recordUse,
}));

vi.mock("@/lib/query/offersQueries", () => ({
  offersListQueryKey: (q: unknown) => ["offers", "list", q],
  fetchOffersList: offers.fetchOffersList,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole:
      perms.role === "viewer"
        ? "viewer"
        : perms.role === "editor"
          ? "support"
          : perms.role === "super_admin"
            ? "superadmin"
            : "approver",
    role: perms.role,
    ready: true,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import CouponsPage from "./CouponsPage";
import {
  couponListResponse,
  FIXTURE_COULD_NOT_LOAD,
  FIXTURE_ENDED,
  FIXTURE_LIST,
  FIXTURE_LIVE,
  FIXTURE_NOW,
  FIXTURE_NUMBERS,
  FIXTURE_STARTS_LATER,
} from "./couponFixtures";

import {
  address,
  lagAddress,
  startAt,
} from "@/redesign/testing/addressHistory";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <CouponsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({
    now: FIXTURE_NOW,
    toFake: ["Date"],
  });
  startAt("/coupon");
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.listCoupons.mockResolvedValue(couponListResponse([...FIXTURE_LIST]));
  api.saveCoupon.mockResolvedValue({ ok: true });
  api.deleteCoupon.mockResolvedValue({ archived: true });
  api.loadCouponNumbers.mockResolvedValue(FIXTURE_NUMBERS);
  api.recordUse.mockResolvedValue({ recorded: true });
  offers.fetchOffersList.mockResolvedValue({
    data: [
      {
        _id: "o-shopee",
        offer_name: "Shopee TH",
        offer_name_display: "Shopee TH",
        countries: "TH",
        categories: "Shopping",
      },
    ],
    page: 1,
    limit: 100,
    total: 1,
    totalPages: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("CouponsPage: drawn states", () => {
  it("1A Coupons", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Save ten")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Coupons" }),
    ).toBeTruthy();
    expect(screen.getByText("August twenty")).toBeTruthy();
    expect(screen.getByText("June five")).toBeTruthy();
    expect(screen.getAllByText("Live").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Starts later").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Ended").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Add a coupon" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Save ten" })).toBeTruthy();
  });

  it("1B One coupon's numbers", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "View Save ten" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "View Save ten" }));
    await waitFor(() => {
      expect(api.loadCouponNumbers).toHaveBeenCalledWith("c-live");
    });
    const panel = await screen.findByRole("dialog", { name: "Save ten" });
    expect(within(panel).getByText("SAVE10")).toBeTruthy();
    expect(within(panel).getByText("Detail views")).toBeTruthy();
    expect(within(panel).getByText("40")).toBeTruthy();
    expect(within(panel).getByText("Code copied")).toBeTruthy();
    expect(within(panel).getByText("12")).toBeTruthy();
    // The server's copy rate is a percentage already: never 3000%.
    expect(within(panel).getByText("30.0%")).toBeTruthy();
    expect(within(panel).getByText("Uses recorded")).toBeTruthy();
  });

  it("1C Add a coupon", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Add a coupon" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Add a coupon" }));
    const panel = screen.getByRole("dialog", { name: "Add a coupon" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Brand")).toBeTruthy();
    expect(within(panel).getByLabelText("Name")).toBeTruthy();
    expect(within(panel).getByLabelText("Code")).toBeTruthy();
    expect(within(panel).getByLabelText("Discount type")).toBeTruthy();
    expect(within(panel).getByLabelText("Max cap (optional)")).toBeTruthy();
    expect(
      within(panel).getByLabelText("Minimum spend (optional)"),
    ).toBeTruthy();
    expect(
      within(panel).getByLabelText("How many codes (optional)"),
    ).toBeTruthy();
    expect(within(panel).getByLabelText("Uses per member")).toBeTruthy();
    expect(within(panel).getByLabelText("Who can see it")).toBeTruthy();
    expect(within(panel).getByLabelText("Ends")).toBeTruthy();
  });

  it("1D Delete", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Delete Save ten" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Delete Save ten" }));
    expect(
      screen.getByRole("heading", { name: "Delete Save ten?" }),
    ).toBeTruthy();
    expect(screen.getByText(/Members stop seeing this code/i)).toBeTruthy();
    const confirmButtons = screen.getAllByRole("button", {
      name: "Delete Save ten",
    });
    await user.click(confirmButtons[confirmButtons.length - 1]!);
    await waitFor(() => {
      expect(api.deleteCoupon).toHaveBeenCalledWith("c-live");
    });
  });

  it("1E None yet", async () => {
    api.listCoupons.mockResolvedValue(couponListResponse([]));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No coupons yet")).toBeTruthy();
    });
    expect(screen.getByText(/Add a coupon so members can copy/i)).toBeTruthy();
  });

  it("1F Loading", () => {
    api.listCoupons.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByText("Loading coupons")).toBeTruthy();
  });

  it("1G Could not load", async () => {
    api.listCoupons.mockRejectedValue(new Error(FIXTURE_COULD_NOT_LOAD));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Could not load coupons/i)).toBeTruthy();
    });
    expect(screen.getByText(FIXTURE_COULD_NOT_LOAD)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/i })).toBeTruthy();
  });

  it("viewer hides Add / Edit / Delete", async () => {
    perms.role = "viewer";
    perms.denied.add("coupon:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Save ten")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Add a coupon" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Save ten" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete Save ten" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "View Save ten" })).toBeTruthy();
  });

  it("editor may Add / Edit but not Delete", async () => {
    perms.role = "editor";
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Save ten")).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "Add a coupon" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Save ten" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete Save ten" }),
    ).toBeNull();
  });

  it("filters the list from the Live frame", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Save ten")).toBeTruthy();
    });
    await user.click(screen.getByTitle("Show only live coupons"));
    expect(screen.getByText("Save ten")).toBeTruthy();
    expect(screen.queryByText("August twenty")).toBeNull();
    expect(screen.queryByText("June five")).toBeNull();
  });

  it("Brand filter narrows the list", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api.listCoupons.mockResolvedValue(
      couponListResponse([
        FIXTURE_LIVE,
        {
          ...FIXTURE_STARTS_LATER,
          offer_id: {
            _id: "o-lazada",
            offer_name: "Lazada TH",
            offer_name_display: "Lazada TH",
          },
        },
      ]),
    );
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Save ten")).toBeTruthy();
      expect(screen.getByText("August twenty")).toBeTruthy();
    });
    await user.selectOptions(screen.getByLabelText("Brand"), "Lazada TH");
    expect(screen.getByText("August twenty")).toBeTruthy();
    expect(screen.queryByText("Save ten")).toBeNull();
  });
});

describe("CouponNumbersPanel record gate", () => {
  it("offers Record a use when the admin may manage coupons", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "View Save ten" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "View Save ten" }));
    await waitFor(() => {
      expect(api.loadCouponNumbers).toHaveBeenCalled();
    });
    const panel = await screen.findByRole("dialog", { name: "Save ten" });
    expect(
      within(panel).getByRole("button", { name: "Record a use" }),
    ).toBeTruthy();
    expect(FIXTURE_LIVE.name).toBe("Save ten");
  });
});

describe("CouponsPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each coupon as an h2 card with its brand, discount, validity, status and View button", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Coupons" });
    // The page's h1 is the only heading above the list.
    const cards = expectCards("Coupons", /./, 2);
    const saveTen = cards.find((card) =>
      within(card).queryByRole("heading", { name: "Save ten" }),
    );
    expect(saveTen).toBeTruthy();
    expectCardParts(saveTen as HTMLElement, {
      status: "Live",
      facts: ["Brand", "Discount", "Valid"],
      folded: ["Coupon", "Code copies"],
      action: "View Save ten",
    });
    expect(
      cards.some((card) =>
        within(card).queryByRole("heading", { name: "August twenty" }),
      ),
    ).toBe(true);
    expect(
      cards.some((card) =>
        within(card).queryByRole("heading", { name: "June five" }),
      ),
    ).toBe(true);
  });

  it("given two brands' coupons share a name > then each card adds its brand, never a bare number", async () => {
    api.listCoupons.mockResolvedValue(
      couponListResponse([
        { ...FIXTURE_LIVE, name: "Welcome 10%" },
        {
          ...FIXTURE_LIVE,
          _id: "c-live-lazada",
          code: "LZ10",
          name: "Welcome 10%",
          offer_id: {
            _id: "o-lazada",
            offer_name: "Lazada TH",
            offer_name_display: "Lazada TH",
          },
        },
      ]),
    );
    renderPage();
    await screen.findByRole("list", { name: "Coupons" });
    const cards = expectCards("Coupons", /^Welcome 10%, /, 2);
    expect(
      cards.map((card) => within(card).getByRole("heading").textContent).sort(),
    ).toEqual(["Welcome 10%, Lazada TH", "Welcome 10%, Shopee TH"]);
  });
});

describe("CouponsPage: Show on page 1 (#5707)", () => {
  it("draws the rows the chosen size says, without pressing Next first", async () => {
    api.listCoupons.mockResolvedValue(
      couponListResponse(
        Array.from({ length: 60 }, (_, i) => ({
          ...FIXTURE_LIVE,
          _id: `c${String(i).padStart(4, "0")}`,
          code: `CODE${String(i).padStart(2, "0")}`,
          name: `Coupon ${String(i).padStart(2, "0")}`,
        })),
      ),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Coupons" });
    await within(table).findByText("Coupon 00");
    const bodyRows = () => within(table).getAllByRole("row").length - 1;
    const nav = pagerNav();
    expect(bodyRows()).toBe(25);
    chooseShow(nav, 10);
    expect(pagerRange(nav)).toBe("Showing 1 to 10 of 60 results");
    expect(bodyRows()).toBe(10);
    chooseShow(nav, 50);
    expect(pagerRange(nav)).toBe("Showing 1 to 50 of 60 results");
    expect(bodyRows()).toBe(50);
  });
});

describe("CouponsPage keeps its list view in the address (#5707 S13)", () => {
  const sixty = () =>
    couponListResponse(
      Array.from({ length: 60 }, (_, i) => ({
        ...FIXTURE_LIVE,
        _id: `c${String(i).padStart(4, "0")}`,
        code: `CODE${String(i).padStart(2, "0")}`,
        name: `Coupon ${String(i).padStart(2, "0")}`,
      })),
    );

  it("a deep link restores the frame", async () => {
    startAt("/coupon?frame=ended");
    renderPage();
    await screen.findByText("June five");
    expect(screen.queryByText("Save ten")).toBeNull();
    expect(screen.queryByText("August twenty")).toBeNull();
    expect(address()).toBe("/coupon?frame=ended");
  });

  it("a frame press rewrites this entry, and a second press removes it", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Save ten");
    const before = window.history.length;
    await user.click(screen.getByTitle("Show only coupons that start later"));
    await waitFor(() => expect(address()).toBe("/coupon?frame=starts-later"));
    expect(screen.queryByText("Save ten")).toBeNull();
    expect(screen.getByText("August twenty")).toBeTruthy();
    await user.click(screen.getByTitle("Show all coupons"));
    await waitFor(() => expect(address()).toBe("/coupon"));
    expect(screen.getByText("Save ten")).toBeTruthy();
    expect(window.history.length).toBe(before);
  });

  it("a deep link restores the page and the size", async () => {
    api.listCoupons.mockResolvedValue(sixty());
    startAt("/coupon?page=2&size=10");
    renderPage();
    const table = await screen.findByRole("table", { name: "Coupons" });
    await within(table).findByText("Coupon 10");
    expect(pagerRange(pagerNav())).toBe("Showing 11 to 20 of 60 results");
    expect(address()).toBe("/coupon?page=2&size=10");
  });

  it("Next writes the page, and Show writes the size and goes back to page 1", async () => {
    api.listCoupons.mockResolvedValue(sixty());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Coupon 00");
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/coupon?page=2"));
    expect(pagerRange(pagerNav())).toBe("Showing 26 to 50 of 60 results");
    chooseShow(pagerNav(), 50);
    await waitFor(() => expect(address()).toBe("/coupon?size=50"));
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 50 of 60 results");
    chooseShow(pagerNav(), 25);
    await waitFor(() => expect(address()).toBe("/coupon"));
    expect(window.history.length).toBe(before);
  });

  it("a frame press on page 2 goes back to page 1", async () => {
    api.listCoupons.mockResolvedValue(sixty());
    startAt("/coupon?page=2&size=10");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Coupon 10");
    await user.click(screen.getByTitle("Show only live coupons"));
    await waitFor(() => expect(address()).toBe("/coupon?size=10&frame=live"));
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 10 of 60 results");
  });

  it("a deep link past the last page shows the last page, and the address says so", async () => {
    api.listCoupons.mockResolvedValue(sixty());
    startAt("/coupon?page=9&kept=1");
    renderPage();
    await screen.findByText("Coupon 50");
    await waitFor(() => expect(address()).toBe("/coupon?page=3&kept=1"));
    expect(pagerRange(pagerNav())).toBe("Showing 51 to 60 of 60 results");
  });

  it("strips a bad frame and size and keeps the other keys", async () => {
    startAt("/coupon?frame=Live&size=15&kept=1");
    renderPage();
    await screen.findByText("Save ten");
    await waitFor(() => expect(address()).toBe("/coupon?kept=1"));
    expect(screen.getByText("June five")).toBeTruthy();
  });

  it("a search and a brand are never written, and each goes back to page 1", async () => {
    api.listCoupons.mockResolvedValue(sixty());
    startAt("/coupon?page=2&kept=1");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Coupon 25");
    await user.selectOptions(screen.getByLabelText("Brand"), "Shopee TH");
    await waitFor(() => expect(address()).toBe("/coupon?kept=1"));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/coupon?kept=1&page=2"));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search coupons" }),
      {
        target: { value: "SAVE10" },
      },
    );
    await waitFor(() => expect(address()).toBe("/coupon?kept=1"));
    expect(address()).not.toMatch(/SAVE10|Shopee/i);
  });

  it("a brand change shows page 1 while the address catches up", async () => {
    const coupons = sixty().data;
    const otherBrand = {
      _id: "o-lazada",
      offer_name: "Lazada TH",
      offer_name_display: "Lazada TH",
    };
    api.listCoupons.mockResolvedValue(
      couponListResponse(
        coupons.map((coupon, index) =>
          index < 30 ? coupon : { ...coupon, offer_id: otherBrand },
        ),
      ),
    );
    startAt("/coupon?page=3");
    renderPage();
    await screen.findByText("Coupon 50");
    expect(pagerRange(pagerNav())).toBe("Showing 51 to 60 of 60 results");

    lagAddress();
    fireEvent.change(screen.getByLabelText("Brand"), {
      target: { value: "Shopee TH" },
    });
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 25 of 30 results");
    expect(screen.getByText("Coupon 00")).toBeVisible();
    expect(screen.queryByText("Coupon 25")).toBeNull();

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/coupon");
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 25 of 30 results");
    expect(screen.getByText("Coupon 00")).toBeVisible();

    fireEvent.click(within(pagerNav()).getByRole("button", { name: "Next" }));
    expect(address()).toBe("/coupon?page=2");
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(pagerRange(pagerNav())).toBe("Showing 26 to 30 of 30 results");
    expect(screen.getByText("Coupon 25")).toBeVisible();
  });

  it("a cached search shows page 1 while the address catches up", async () => {
    const allCoupons = couponListResponse(
      sixty().data.map((coupon, index) =>
        index >= 20 && index < 50
          ? { ...coupon, name: `Festival ${coupon.name}` }
          : coupon,
      ),
    );
    api.listCoupons.mockImplementation(async ({ search }) =>
      couponListResponse(
        allCoupons.data.filter((coupon) => coupon.name?.includes(search)),
      ),
    );
    renderPage();
    await screen.findByText("Coupon 00");
    const search = screen.getByRole("searchbox", { name: "Search coupons" });
    fireEvent.change(search, { target: { value: "Festival" } });
    await screen.findByText("Festival Coupon 35");
    expect(screen.queryByText("Coupon 00")).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    await screen.findByText("Coupon 00");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(address()).toBe("/coupon?page=3");
    expect(screen.getByText("Coupon 50")).toBeVisible();

    lagAddress();
    fireEvent.change(search, { target: { value: "Festival" } });
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 25 of 30 results");
    expect(screen.getByText("Festival Coupon 20")).toBeVisible();
    expect(screen.queryByText("Festival Coupon 45")).toBeNull();

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/coupon");
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 25 of 30 results");

    fireEvent.click(within(pagerNav()).getByRole("button", { name: "Next" }));
    expect(address()).toBe("/coupon?page=2");
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(pagerRange(pagerNav())).toBe("Showing 26 to 30 of 30 results");
    expect(screen.getByText("Festival Coupon 45")).toBeVisible();
  });

  it("clearing search refetches the cached unfiltered list", async () => {
    api.listCoupons.mockResolvedValue(couponListResponse([FIXTURE_LIVE]));
    renderPage();
    await screen.findByRole("button", { name: "View Save ten" });
    const search = screen.getByRole("searchbox", { name: "Search coupons" });
    api.listCoupons.mockResolvedValue(
      couponListResponse([FIXTURE_STARTS_LATER]),
    );
    fireEvent.change(search, { target: { value: "August" } });
    await screen.findByRole("button", { name: "View August twenty" });

    api.listCoupons.mockResolvedValue(couponListResponse([FIXTURE_ENDED]));
    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "View June five" }),
      ).not.toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "View Save ten" })).toBeNull();
    expect(api.listCoupons).toHaveBeenLastCalledWith({
      search: "",
      page: 1,
      limit: 100,
    });
  });

  it("Clear filters drops the frame and the page, and keeps other keys", async () => {
    api.listCoupons.mockResolvedValue(
      couponListResponse([FIXTURE_LIVE, FIXTURE_STARTS_LATER]),
    );
    startAt("/coupon?frame=ended&page=2&kept=1");
    renderPage();
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    fireEvent.click(clear);
    await waitFor(() => expect(address()).toBe("/coupon?kept=1"));
    expect(screen.getByText("Save ten")).toBeTruthy();
    expect(screen.getByText("August twenty")).toBeTruthy();
  });

  it("View puts the coupon id in the address as a new entry, and Back closes it", async () => {
    startAt("/coupon?frame=live");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Save ten");
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "View Save ten" }));
    await screen.findByRole("dialog", { name: "Save ten" });
    expect(address()).toBe("/coupon?frame=live&open=c-live");
    expect(window.history.length).toBe(before + 1);
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => {
      expect(address()).toBe("/coupon?frame=live");
      expect(screen.queryByRole("dialog", { name: "Save ten" })).toBeNull();
    });
  });

  it("Close coupon removes the id from the address", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Save ten");
    await user.click(screen.getByRole("button", { name: "View Save ten" }));
    const panel = await screen.findByRole("dialog", { name: "Save ten" });
    await user.click(
      within(panel).getByRole("button", { name: "Close coupon" }),
    );
    await waitFor(() => expect(address()).toBe("/coupon"));
    expect(screen.queryByRole("dialog", { name: "Save ten" })).toBeNull();
  });

  it("Close returns focus to View after a tap that did not focus it", async () => {
    renderPage();
    const view = await screen.findByRole("button", { name: "View Save ten" });
    lagAddress();
    // A Safari tap leaves focus where it was. Next applies the history push
    // after the kit has forgotten which control was pressed.
    fireEvent.click(view);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const panel = screen.getByRole("dialog", { name: "Save ten" });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close coupon" }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view).toHaveFocus();
    await waitFor(() => expect(address()).toBe("/coupon"));

    await act(async () => window.history.forward());
    await screen.findByRole("dialog", { name: "Save ten" });
    expect(address()).toBe("/coupon?open=c-live");
    await act(async () => window.history.back());
    await waitFor(() => expect(view).toHaveFocus());
    expect(address()).toBe("/coupon");
  });

  it("closing a deep-linked coupon outside the frame focuses search", async () => {
    startAt("/coupon?frame=ended&open=c-live");
    renderPage();
    const panel = await screen.findByRole("dialog", { name: "Save ten" });
    expect(screen.queryByRole("button", { name: "View Save ten" })).toBeNull();
    const search = screen.getByRole("searchbox", { name: "Search coupons" });
    fireEvent.keyDown(
      within(panel).getByRole("button", { name: "Close coupon" }),
      {
        key: "Escape",
      },
    );

    expect(address()).toBe("/coupon?frame=ended");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(search).toHaveFocus();
  });

  it("closing a coupon after its View button leaves the page focuses search", async () => {
    api.listCoupons.mockResolvedValue(sixty());
    renderPage();
    const view = await screen.findByRole("button", { name: "View Coupon 00" });
    fireEvent.click(view);
    const panel = await screen.findByRole("dialog", { name: "Coupon 00" });

    fireEvent.click(within(pagerNav()).getByRole("button", { name: "Next" }));
    expect(address()).toBe("/coupon?open=c0000&page=2");
    expect(view).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View Coupon 25" }),
    ).toBeVisible();

    fireEvent.click(
      within(panel).getByRole("button", { name: "Close coupon" }),
    );
    expect(address()).toBe("/coupon?page=2");
    expect(screen.queryByRole("dialog", { name: "Coupon 00" })).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "Search coupons" }),
    ).toHaveFocus();
  });

  it("a deep link opens the coupon from the rows on screen", async () => {
    startAt("/coupon?open=c-ended");
    renderPage();
    const panel = await screen.findByRole("dialog", { name: "June five" });
    expect(panel).toBeTruthy();
    await waitFor(() => {
      expect(api.loadCouponNumbers).toHaveBeenCalledWith(FIXTURE_ENDED._id);
    });
    expect(address()).toBe("/coupon?open=c-ended");
  });

  it("a failed first list read leaves the linked page and coupon in the address", async () => {
    const href = "/coupon?page=2&open=c-live";
    startAt(href);
    api.listCoupons.mockRejectedValue(new Error(FIXTURE_COULD_NOT_LOAD));
    renderPage();
    await screen.findByText("Could not load coupons");
    expect(screen.getByText(FIXTURE_COULD_NOT_LOAD)).toBeVisible();
    expect(address()).toBe(href);
  });

  it("a revisit keeps the linked page and coupon until the fresh list answers", async () => {
    const cachedCoupons = sixty().data.slice(0, 25);
    api.listCoupons.mockResolvedValue(couponListResponse(cachedCoupons));
    const client = makeTestQueryClient();
    const firstVisit = renderPage(client);
    await screen.findByRole("button", { name: "View Coupon 00" });
    firstVisit.unmount();

    const href = "/coupon?page=2&open=c-new-on-revisit";
    const freshResponse = couponListResponse([
      ...cachedCoupons,
      {
        ...FIXTURE_LIVE,
        _id: "c-new-on-revisit",
        name: "Fresh offer",
        code: "FRESH26",
      },
    ]);
    const freshList = Promise.withResolvers<typeof freshResponse>();
    api.listCoupons.mockReturnValue(freshList.promise);
    try {
      startAt(href);
      renderPage(client);
      expect(new URLSearchParams(window.location.search).get("open")).toBe(
        "c-new-on-revisit",
      );
      expect(address()).toBe(href);
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      freshList.resolve(freshResponse);
    }
    await waitFor(() =>
      expect(pagerRange(pagerNav())).toBe("Showing 26 to 26 of 26 results"),
    );
    expect(screen.getByRole("dialog", { name: "Fresh offer" })).toBeVisible();
    expect(address()).toBe(href);
  });

  it("a revisit drops the cached open coupon when the fresh list omits it", async () => {
    api.listCoupons.mockResolvedValue(couponListResponse([FIXTURE_LIVE]));
    const client = makeTestQueryClient();
    const firstVisit = renderPage(client);
    await screen.findByRole("button", { name: "View Save ten" });
    firstVisit.unmount();

    const href = "/coupon?open=c-live&kept=1";
    const freshResponse = couponListResponse([FIXTURE_STARTS_LATER]);
    const freshList = Promise.withResolvers<typeof freshResponse>();
    api.listCoupons.mockReturnValue(freshList.promise);
    try {
      startAt(href);
      renderPage(client);
      expect(address()).toBe(href);
      expect(
        screen.getByRole("button", { name: "View Save ten" }),
      ).toBeVisible();
    } finally {
      freshList.resolve(freshResponse);
    }

    await screen.findByRole("button", { name: "View August twenty" });
    expect(address()).toBe("/coupon?kept=1");
    expect(screen.queryByRole("dialog", { name: "Save ten" })).toBeNull();
  });

  it("a search during a revisit's pending read keeps the cached coupon open", async () => {
    api.listCoupons.mockResolvedValue(couponListResponse([FIXTURE_LIVE]));
    const client = makeTestQueryClient();
    const firstVisit = renderPage(client);
    await screen.findByRole("button", { name: "View Save ten" });
    firstVisit.unmount();

    const href = "/coupon?open=c-live&kept=1";
    const freshResponse = couponListResponse([FIXTURE_ENDED]);
    const freshList = Promise.withResolvers<typeof freshResponse>();
    api.listCoupons.mockReturnValueOnce(freshList.promise);
    api.listCoupons.mockResolvedValue(
      couponListResponse([FIXTURE_STARTS_LATER]),
    );
    const openPanel = () => screen.queryByRole("dialog", { name: "Save ten" });

    try {
      startAt(href);
      renderPage(client);
      expect(openPanel()).toBeVisible();
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Search coupons" }),
        {
          target: { value: "August" },
        },
      );
      expect(openPanel()).not.toBeNull();
      expect(address()).toBe(href);

      await screen.findByRole("button", { name: "View August twenty" });
      expect(openPanel()).toBeVisible();
      expect(address()).toBe(href);
    } finally {
      freshList.resolve(freshResponse);
    }

    // Wait for the abandoned response to land in its own cache entry.
    await waitFor(() => {
      expect(client.getQueryData(["coupons", "list", ""])).toEqual(
        freshResponse,
      );
    });
    expect(openPanel()).toBeVisible();
    expect(address()).toBe(href);
  });

  it("keeps the confirmed coupon for Edit after passing through a stale cached search", async () => {
    const client = makeTestQueryClient();
    let storedCoupon = FIXTURE_LIVE;
    api.listCoupons.mockImplementation(async ({ search }: { search: string }) =>
      couponListResponse([
        search === "Lazada" ? FIXTURE_STARTS_LATER : storedCoupon,
      ]),
    );
    api.saveCoupon.mockImplementation(
      async ({ code, discount }: CouponSubmitPayload) => {
        storedCoupon = { ...storedCoupon, code, discount };
        return { ok: true };
      },
    );

    renderPage(client);
    const searchBox = screen.getByRole("searchbox", { name: "Search coupons" });
    await screen.findByText("Code SAVE10");
    fireEvent.change(searchBox, { target: { value: "Save" } });
    await waitFor(() => {
      expect(client.getQueryData(["coupons", "list", "Save"])).toEqual(
        couponListResponse([FIXTURE_LIVE]),
      );
    });
    fireEvent.change(searchBox, { target: { value: "" } });

    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Save ten" }),
    );
    const tableEditor = within(
      screen.getByRole("dialog", { name: "Save ten" }),
    );
    fireEvent.change(tableEditor.getByLabelText("Code"), {
      target: { value: "SAVE20" },
    });
    fireEvent.change(tableEditor.getByLabelText("Percent"), {
      target: { value: "20" },
    });
    fireEvent.click(tableEditor.getByRole("button", { name: "Save" }));
    await screen.findByText("Code SAVE20");
    const savedFields = { code: "SAVE20", discount: 20 };
    expect(api.saveCoupon).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: "c-live", ...savedFields }),
    );
    expect(storedCoupon).toMatchObject(savedFields);

    fireEvent.click(screen.getByRole("button", { name: "View Save ten" }));
    const openPanel = () =>
      within(screen.getByRole("dialog", { name: "Save ten" }));
    expect(openPanel().getByText("SAVE20")).toBeVisible();

    // Hold the re-read while typing through the search cached before the save.
    const pendingSearch =
      Promise.withResolvers<ReturnType<typeof couponListResponse>>();
    api.listCoupons.mockReturnValueOnce(pendingSearch.promise);
    try {
      fireEvent.change(searchBox, { target: { value: "Save" } });
      expect(screen.getByText("Code SAVE10")).toBeVisible();
      expect(api.listCoupons).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "Save" }),
      );
      fireEvent.change(searchBox, { target: { value: "Lazada" } });
      await screen.findByRole("button", { name: "View August twenty" });

      fireEvent.click(openPanel().getByRole("button", { name: "Edit" }));
      const panelEditor = within(
        screen.getByRole("dialog", { name: "Save ten" }),
      );
      fireEvent.click(panelEditor.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(api.saveCoupon).toHaveBeenCalledTimes(2));
      expect(api.saveCoupon.mock.calls[1]?.[0]).toMatchObject({
        id: "c-live",
        ...savedFields,
      });
      expect(storedCoupon).toMatchObject(savedFields);
    } finally {
      pendingSearch.resolve(couponListResponse([storedCoupon]));
    }
  });

  it("keeps the confirmed coupon for Edit while a stale cached search still lists it", async () => {
    const client = makeTestQueryClient();
    let storedCoupon = FIXTURE_LIVE;
    api.listCoupons.mockImplementation(async () =>
      couponListResponse([storedCoupon]),
    );
    api.saveCoupon.mockImplementation(
      async ({ code, discount }: CouponSubmitPayload) => {
        storedCoupon = { ...storedCoupon, code, discount };
        return { ok: true };
      },
    );

    renderPage(client);
    const searchBox = screen.getByRole("searchbox", { name: "Search coupons" });
    await screen.findByText("Code SAVE10");
    // Cache the "Save" search while it still holds the coupon before the save.
    fireEvent.change(searchBox, { target: { value: "Save" } });
    await waitFor(() => {
      expect(client.getQueryData(["coupons", "list", "Save"])).toEqual(
        couponListResponse([FIXTURE_LIVE]),
      );
    });
    fireEvent.change(searchBox, { target: { value: "" } });

    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Save ten" }),
    );
    const tableEditor = within(
      screen.getByRole("dialog", { name: "Save ten" }),
    );
    fireEvent.change(tableEditor.getByLabelText("Code"), {
      target: { value: "SAVE20" },
    });
    fireEvent.change(tableEditor.getByLabelText("Percent"), {
      target: { value: "20" },
    });
    fireEvent.click(tableEditor.getByRole("button", { name: "Save" }));
    await screen.findByText("Code SAVE20");
    const savedFields = { code: "SAVE20", discount: 20 };
    expect(storedCoupon).toMatchObject(savedFields);

    fireEvent.click(screen.getByRole("button", { name: "View Save ten" }));
    const openPanel = () =>
      within(screen.getByRole("dialog", { name: "Save ten" }));
    expect(openPanel().getByText("SAVE20")).toBeVisible();

    // Hold the re-read of the search cached before the save, and stay on it.
    const pendingSearch =
      Promise.withResolvers<ReturnType<typeof couponListResponse>>();
    api.listCoupons.mockReturnValueOnce(pendingSearch.promise);
    try {
      fireEvent.change(searchBox, { target: { value: "Save" } });
      expect(api.listCoupons).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "Save" }),
      );
      // The table still draws the cached row; the open coupon keeps the
      // values this visit confirmed.
      expect(screen.getByText("Code SAVE10")).toBeVisible();
      expect(openPanel().getByText("SAVE20")).toBeVisible();
      expect(openPanel().queryByText("SAVE10")).toBeNull();

      fireEvent.click(openPanel().getByRole("button", { name: "Edit" }));
      const panelEditor = within(
        screen.getByRole("dialog", { name: "Save ten" }),
      );
      expect(panelEditor.getByLabelText("Code")).toHaveValue("SAVE20");
      fireEvent.click(panelEditor.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(api.saveCoupon).toHaveBeenCalledTimes(2));
      expect(api.saveCoupon.mock.calls[1]?.[0]).toMatchObject({
        id: "c-live",
        ...savedFields,
      });
      expect(storedCoupon).toMatchObject(savedFields);
    } finally {
      pendingSearch.resolve(couponListResponse([storedCoupon]));
    }
  });

  it("drops an open id that is not in the rows, and a malformed one", async () => {
    startAt("/coupon?open=c-gone&kept=1");
    renderPage();
    await screen.findByText("Save ten");
    await waitFor(() => expect(address()).toBe("/coupon?kept=1"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.loadCouponNumbers).not.toHaveBeenCalled();
    cleanup();
    startAt("/coupon?open=someone@example.com");
    renderPage();
    await waitFor(() => expect(address()).toBe("/coupon"));
  });

  it("an open coupon a new search no longer lists stays open until closed", async () => {
    startAt("/coupon?open=c-live");
    renderPage();
    await screen.findByRole("dialog", { name: "Save ten" });
    api.listCoupons.mockResolvedValue(
      couponListResponse([FIXTURE_STARTS_LATER]),
    );
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search coupons" }),
      {
        target: { value: "August" },
      },
    );
    await waitFor(() => {
      expect(api.listCoupons).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "August" }),
      );
    });
    const table = await screen.findByRole("table", { name: "Coupons" });
    await within(table).findByText("August twenty");
    expect(within(table).queryByText("Save ten")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Save ten" })).toBeTruthy();
    expect(address()).toBe("/coupon?open=c-live");
  });

  it("Edit from the open coupon closes it in the address and opens the editor", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByText("Save ten");
    await user.click(screen.getByRole("button", { name: "View Save ten" }));
    const panel = await screen.findByRole("dialog", { name: "Save ten" });
    await user.click(within(panel).getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(address()).toBe("/coupon"));
    // The editor takes the coupon's name as its title; the numbers go.
    const editor = screen.getByRole("dialog", { name: "Save ten" });
    expect(within(editor).getByLabelText("Name")).toHaveValue("Save ten");
    expect(screen.queryByText("Detail views")).toBeNull();
  });

  it("Add closes the open coupon in the address and Cancel leaves it closed", async () => {
    startAt("/coupon?open=c-live&kept=1");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByRole("dialog", { name: "Save ten" });

    await user.click(screen.getByRole("button", { name: "Add a coupon" }));
    const editor = screen.getByRole("dialog", { name: "Add a coupon" });
    expect(address()).toBe("/coupon?kept=1");
    await user.click(within(editor).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Add a coupon" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Save ten" })).toBeNull();
  });

  it("deleting the open coupon drops it from the address", async () => {
    startAt("/coupon?open=c-live&kept=1");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await screen.findByRole("dialog", { name: "Save ten" });
    await user.click(
      screen.getAllByRole("button", { name: "Delete Save ten" })[0]!,
    );
    const confirmButtons = screen.getAllByRole("button", {
      name: "Delete Save ten",
    });
    await user.click(confirmButtons[confirmButtons.length - 1]!);
    await waitFor(() => expect(address()).toBe("/coupon?kept=1"));
    expect(api.deleteCoupon).toHaveBeenCalledWith("c-live");
  });
});
