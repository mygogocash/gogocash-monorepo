// @vitest-environment happy-dom
/**
 * Marketplace shops redesign (#4227): one render test per drawn state 1A–1G,
 * plus the viewer permission gate and a refused save (1D).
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/shops",
  useSearchParams: () => new URLSearchParams(),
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
