// @vitest-environment happy-dom
/**
 * Marketplace shops redesign (#4227): one render test per drawn state 1A–1G,
 * plus the viewer permission gate and a refused save (1D).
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
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import {
  FIXTURE_PROGRAMMES,
  FIXTURE_SHOPS_1A,
  FIXTURE_XTRA_PREVIEW,
  listOf,
} from "./marketplaceShopsFixtures";

const api = vi.hoisted(() => ({
  getShopLinks: vi.fn(),
  getShopLinkProgrammes: vi.fn(),
  createShopLink: vi.fn(),
  updateShopLink: vi.fn(),
  previewXtraImport: vi.fn(),
  applyXtraImport: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  countrySet: "all" as "all" | string[],
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getShopLinks: api.getShopLinks,
    getShopLinkProgrammes: api.getShopLinkProgrammes,
    createShopLink: api.createShopLink,
    updateShopLink: api.updateShopLink,
    previewXtraImport: api.previewXtraImport,
    applyXtraImport: api.applyXtraImport,
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
  }),
}));

// The address the page opens on, and the replaces it asks for.
const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace }),
  usePathname: () => "/shops",
  useSearchParams: () => nav.params,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.apiRole === "viewer" || perms.apiRole === undefined
            ? "analyst@gogocash.co"
            : "admin@gogocash.co",
        role: perms.apiRole === "superadmin" ? "super_admin" : "viewer",
        apiRole: perms.apiRole,
      },
    },
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import MarketplaceShopsPage from "./MarketplaceShopsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MarketplaceShopsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  nav.params = new URLSearchParams();
  perms.apiRole = "superadmin";
  perms.countrySet = "all";
  api.getShopLinks.mockResolvedValue(listOf(FIXTURE_SHOPS_1A));
  api.getShopLinkProgrammes.mockResolvedValue(FIXTURE_PROGRAMMES);
  api.createShopLink.mockResolvedValue(FIXTURE_SHOPS_1A[0]);
  api.updateShopLink.mockResolvedValue(FIXTURE_SHOPS_1A[0]);
  api.previewXtraImport.mockResolvedValue(FIXTURE_XTRA_PREVIEW);
  api.applyXtraImport.mockResolvedValue({
    country: "TH",
    created: 1,
    updated: 1,
    skipped: 2,
    plan_hash: "a".repeat(64),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MarketplaceShopsPage: drawn states", () => {
  it("1A Marketplace shops: frames, list, Import and Add", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Marketplace shops",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Xiaomi Thailand")).toBeTruthy();
    expect(screen.getByText("Uniqlo Official")).toBeTruthy();
    expect(screen.getByText("Samsung Official Store")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^On/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Off/ })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Extra rate running/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Import from Commissions Xtra" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a shop" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(3);
  });

  it("1B Import from Commissions Xtra: preview lists will be added, updated, skipped", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Xiaomi Thailand");
    await user.click(
      screen.getByRole("button", { name: "Import from Commissions Xtra" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Import from Commissions Xtra",
    });
    expect(panel.className).toContain("w-[440px]");
    await user.click(
      within(panel).getByRole("button", { name: "Preview import" }),
    );
    expect(await within(panel).findByText(/will be added/)).toBeTruthy();
    expect(within(panel).getByText(/Will be added, off/)).toBeTruthy();
    expect(within(panel).getByText(/Will be updated/)).toBeTruthy();
    expect(
      within(panel).getAllByText(/Already up to date/).length,
    ).toBeGreaterThan(0);
    expect(
      within(panel).getAllByText(/Edited by an admin after import/).length,
    ).toBeGreaterThan(0);
  });

  it("1C Add a shop: 440px panel with the form fields", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Xiaomi Thailand");
    await user.click(screen.getByRole("button", { name: "Add a shop" }));
    const panel = await screen.findByRole("dialog", { name: "Add a shop" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Shop name")).toBeTruthy();
    expect(within(panel).getByLabelText("Marketplace")).toBeTruthy();
    expect(within(panel).getByLabelText("Country")).toBeTruthy();
    expect(within(panel).getByLabelText("Shop link")).toBeTruthy();
    expect(within(panel).getByLabelText("Programme")).toBeTruthy();
    expect(within(panel).getByLabelText("Cashback rate (%)")).toBeTruthy();
    expect(within(panel).getByLabelText("On")).toBeTruthy();
  });

  it("1D The server refuses a save: form stays open with the server's words", async () => {
    const user = userEvent.setup();
    api.updateShopLink.mockRejectedValueOnce({
      response: {
        status: 403,
        data: { message: "Only a Super Admin can change marketplace shops." },
      },
    });
    renderPage();
    await screen.findByText("Xiaomi Thailand");
    await user.click(
      screen.getByRole("button", { name: "Edit Xiaomi Thailand" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Xiaomi Thailand",
    });
    const rate = within(panel).getByLabelText("Cashback rate (%)");
    await user.clear(rate);
    await user.type(rate, "3.25");
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    expect(
      await within(panel).findByText(
        "Only a Super Admin can change marketplace shops.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "Xiaomi Thailand" }),
    ).toBeTruthy();
  });

  it("1E No shops", async () => {
    api.getShopLinks.mockResolvedValueOnce(listOf([]));
    renderPage();
    expect(await screen.findByText("No shops")).toBeTruthy();
    expect(screen.getByText(/Import shops from Commissions Xtra/)).toBeTruthy();
  });

  it("1E No shops match > Clear filters takes the marketplace and country out of the address in one replace, empties the search and reads without it (#5812 review M3)", async () => {
    nav.params = new URLSearchParams("marketplace=shopee&country=TH&tab=x");
    api.getShopLinks.mockImplementation(async (query: { search?: string }) =>
      query.search ? listOf([]) : listOf(FIXTURE_SHOPS_1A),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Marketplace shops" });
    expect(api.getShopLinks).toHaveBeenLastCalledWith(
      expect.objectContaining({ marketplace: "shopee", country: "TH" }),
    );
    const box = screen.getByRole("searchbox", { name: "Find a shop" });
    await user.type(box, "q");
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No shops match")).toBeTruthy();
    nav.replace.mockClear();
    const readsBefore = api.getShopLinks.mock.calls.length;
    await user.click(clear);
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith("/shops?tab=x", {
      scroll: false,
    });
    expect(box).toHaveValue("");
    expect(
      await screen.findByRole("table", { name: "Marketplace shops" }),
    ).toBeTruthy();
    for (const [query] of api.getShopLinks.mock.calls.slice(readsBefore)) {
      expect((query as { search?: string }).search).toBeUndefined();
    }
    expect(document.activeElement).not.toBe(document.body);
  });

  it("1E No shops match under a pressed frame > Clear filters lets go of the frame and lists every shop (#5812 review r2, M1)", async () => {
    api.getShopLinks.mockImplementation(async (query: { search?: string }) =>
      query.search ? listOf([]) : listOf(FIXTURE_SHOPS_1A),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Marketplace shops" });
    await user.click(screen.getByRole("button", { name: /^Off/ }));
    expect(
      screen.getByRole("button", { name: /^Off/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByText("Xiaomi Thailand")).toBeNull();
    await user.type(
      screen.getByRole("searchbox", { name: "Find a shop" }),
      "q",
    );
    await user.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    const table = await screen.findByRole("table", {
      name: "Marketplace shops",
    });
    expect(
      screen.getByRole("button", { name: /^Off/ }).getAttribute("aria-pressed"),
    ).toBe("false");
    for (const shop of [
      "Xiaomi Thailand",
      "Uniqlo Official",
      "Samsung Official Store",
    ]) {
      expect(within(table).getAllByText(shop).length).toBeGreaterThan(0);
    }
  });

  // One filter at a time: with the server's list empty, each filter keeps the
  // frames, the filter row and "No shops match" with Clear filters, never the
  // unfiltered "No shops" that hides them (#5812 review r2, M1).
  it.each([
    ["Marketplace", "marketplace=shopee"],
    ["Country", "country=TH"],
  ])(
    "1E only %s in the address and no shop for it > No shops match, with Clear filters",
    async (_label, address) => {
      nav.params = new URLSearchParams(address);
      api.getShopLinks.mockResolvedValue(listOf([]));
      renderPage();
      expect(await screen.findByText("No shops match")).toBeTruthy();
      expect(screen.queryByText("No shops")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  // The list keeps the last answer on screen while the next loads. After Clear
  // filters that answer is the filtered one, so its emptiness is not the
  // unfiltered list's: the page waits, with the filter row kept and focus in
  // it (#5812 review r3, M1).
  it("1E opened on a marketplace with no shop > Clear filters keeps the filter row and focus and says it is loading while the unfiltered read is out, never No shops (#5812 review r3, M1)", async () => {
    nav.params = new URLSearchParams("marketplace=lazada");
    nav.replace.mockImplementation((href: string) => {
      nav.params = new URLSearchParams(
        href.includes("?") ? href.split("?")[1] : "",
      );
    });
    let answer: (value: ReturnType<typeof listOf>) => void = () => {};
    api.getShopLinks.mockImplementation((query: { marketplace?: string }) =>
      query.marketplace
        ? Promise.resolve(listOf([]))
        : new Promise((resolve) => {
            answer = resolve;
          }),
    );
    const client = makeTestQueryClient();
    const ui = (
      <QueryClientProvider client={client}>
        <MarketplaceShopsPage />
      </QueryClientProvider>
    );
    const view = render(ui);
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    // The address changed: the router mock does not re-render, so do it here.
    view.rerender(ui);
    await waitFor(() =>
      expect(api.getShopLinks).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ marketplace: "lazada" }),
      ),
    );
    expect(screen.queryByText("No shops")).toBeNull();
    expect(screen.queryByText("No shops match")).toBeNull();
    expect(screen.getByText("Loading marketplace shops")).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: "Find a shop" })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => answer(listOf(FIXTURE_SHOPS_1A)));
    expect(
      await screen.findByRole("table", { name: "Marketplace shops" }),
    ).toBeTruthy();
  });

  it("1E only a search and no shop for it > No shops match, with Clear filters and the search box kept (#5812 review r2, M1)", async () => {
    api.getShopLinks.mockImplementation(async (query: { search?: string }) =>
      query.search ? listOf([]) : listOf(FIXTURE_SHOPS_1A),
    );
    renderPage();
    await screen.findByRole("table", { name: "Marketplace shops" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a shop" }), {
      target: { value: "q" },
    });
    expect(await screen.findByText("No shops match")).toBeTruthy();
    expect(screen.queryByText("No shops")).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Find a shop" })).toHaveValue(
      "q",
    );
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  it("1E only a frame pressed when the next read comes back empty > No shops match, with Clear filters (#5812 review r2, M1)", async () => {
    api.getShopLinks.mockImplementation(async (query: { limit: number }) =>
      query.limit === 10
        ? listOf([], { total: 0 })
        : listOf(FIXTURE_SHOPS_1A, { total: 30 }),
    );
    renderPage();
    await screen.findByRole("table", { name: "Marketplace shops" });
    fireEvent.click(screen.getByRole("button", { name: /^Off/ }));
    const nav10 = screen.getByRole("navigation", {
      name: "Marketplace shops pages",
    });
    fireEvent.change(within(nav10).getByLabelText("Show"), {
      target: { value: "10" },
    });
    expect(await screen.findByText("No shops match")).toBeTruthy();
    expect(screen.queryByText("No shops")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Off/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  it("Show 50 that leaves one page keeps the pager, so 10 or 25 can be picked again (#5812 review L1)", async () => {
    api.getShopLinks.mockImplementation(async (query: { limit: number }) =>
      listOf(FIXTURE_SHOPS_1A, {
        total: 30,
        limit: query.limit,
        totalPages: Math.ceil(30 / query.limit),
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const nav25 = await screen.findByRole("navigation", {
      name: "Marketplace shops pages",
    });
    await user.selectOptions(within(nav25).getByLabelText("Show"), "50");
    await waitFor(() =>
      expect(api.getShopLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    const nav50 = await screen.findByRole("navigation", {
      name: "Marketplace shops pages",
    });
    expect(within(nav50).getByLabelText("Show")).toHaveValue("50");
    await user.selectOptions(within(nav50).getByLabelText("Show"), "10");
    await waitFor(() =>
      expect(api.getShopLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 10 }),
      ),
    );
  });

  it("1F Loading", () => {
    api.getShopLinks.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading marketplace shops")).toBeTruthy();
  });

  it("1G Could not load", async () => {
    api.getShopLinks.mockRejectedValueOnce({
      response: {
        status: 500,
        data: { message: "marketplace shops unavailable" },
      },
    });
    renderPage();
    expect(
      await screen.findByText(/Could not load marketplace shops/),
    ).toBeTruthy();
    expect(screen.getByText(/marketplace shops unavailable/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("MarketplaceShopsPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no Import, Add or Edit", async () => {
    perms.apiRole = "viewer";
    renderPage();
    expect(await screen.findByText("Xiaomi Thailand")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Import from Commissions Xtra" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a shop" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  it("a save the server refuses keeps the edit open with the server's words", async () => {
    const user = userEvent.setup();
    api.createShopLink.mockRejectedValueOnce({
      response: {
        status: 400,
        data: { message: "Link is not a shop page on this marketplace." },
      },
    });
    renderPage();
    await screen.findByText("Xiaomi Thailand");
    await user.click(screen.getByRole("button", { name: "Add a shop" }));
    const panel = await screen.findByRole("dialog", { name: "Add a shop" });
    await user.type(within(panel).getByLabelText("Shop name"), "Test Shop");
    await user.type(
      within(panel).getByLabelText("Shop link"),
      "https://shopee.co.th/test.shop",
    );
    await waitFor(() => expect(api.getShopLinkProgrammes).toHaveBeenCalled());
    await user.selectOptions(
      within(panel).getByLabelText("Programme"),
      "o-shopee-th-cps",
    );
    await user.type(within(panel).getByLabelText("Cashback rate (%)"), "2.5");
    await user.click(within(panel).getByRole("button", { name: "Add shop" }));
    expect(
      await within(panel).findByText(
        "Link is not a shop page on this marketplace.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add a shop" })).toBeTruthy();
  });
});

describe("MarketplaceShopsPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each shop as an h2 card with its marketplace, programme, cashback, status and Edit button", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Marketplace shops" });
    const cards = expectCards("Marketplace shops", /./, 2);
    expect(cards).toHaveLength(3);
    const xiaomi = cards.find((card) =>
      within(card).queryByRole("heading", { name: "Xiaomi Thailand" }),
    );
    expect(xiaomi).toBeTruthy();
    expectCardParts(xiaomi as HTMLElement, {
      status: "On",
      facts: ["Marketplace", "Programme", "Cashback", "Extra rate dates"],
      folded: ["Shop"],
      action: "Edit Xiaomi Thailand",
    });
    expect(
      cards.map((card) => within(card).getByRole("heading").textContent).sort(),
    ).toEqual(["Samsung Official Store", "Uniqlo Official", "Xiaomi Thailand"]);
  });

  it("given one shop name on two marketplaces > then each card adds its marketplace and country", async () => {
    api.getShopLinks.mockResolvedValue(
      listOf([
        FIXTURE_SHOPS_1A[0],
        {
          ...FIXTURE_SHOPS_1A[1],
          shop_name: FIXTURE_SHOPS_1A[0].shop_name,
        },
      ]),
    );
    renderPage();
    await screen.findByRole("list", { name: "Marketplace shops" });
    const cards = expectCards("Marketplace shops", /^Xiaomi Thailand, /, 2);
    expect(
      cards.map((card) => within(card).getByRole("heading").textContent).sort(),
    ).toEqual(["Xiaomi Thailand, Lazada TH", "Xiaomi Thailand, Shopee TH"]);
  });
});
