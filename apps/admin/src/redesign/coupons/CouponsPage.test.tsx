// @vitest-environment happy-dom
/**
 * Coupons redesign (#4237): one render test per drawn state 1A–1G,
 * plus viewer gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import CouponsPage from "./CouponsPage";
import {
  couponListResponse,
  FIXTURE_COULD_NOT_LOAD,
  FIXTURE_LIST,
  FIXTURE_LIVE,
  FIXTURE_NOW,
  FIXTURE_NUMBERS,
  FIXTURE_STARTS_LATER,
} from "./couponFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

function renderPage() {
  const client = makeTestQueryClient();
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
