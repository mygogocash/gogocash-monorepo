// @vitest-environment happy-dom
/**
 * Store shops redesign (#4258): one render test per drawn state 1A–1E,
 * plus viewer and country-team permission gates.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { cardParts, stackedCard } from "@/redesign/testing/stackedCards";
import type { CatalogShop } from "@/types/catalog";

const api = vi.hoisted(() => ({
  listStoreShops: vi.fn(),
  listStoreProducts: vi.fn(),
  updateStoreShop: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("./shopApi", async () => {
  const actual = await vi.importActual<typeof import("./shopApi")>("./shopApi");
  return {
    ...actual,
    listStoreShops: api.listStoreShops,
    listStoreProducts: api.listStoreProducts,
    updateStoreShop: api.updateStoreShop,
  };
});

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
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("../brands/BrandLogo", () => ({
  default: ({ name }: { name: string; logo: string }) => (
    <span data-testid={`logo-${name}`} />
  ),
}));

import StoreShopsPage from "./StoreShopsPage";
import StoreShopsPanel from "./StoreShopsPanel";
import {
  FIXTURE_COULD_NOT_SAVE,
  FIXTURE_LIST,
  FIXTURE_PRODUCTS,
  FIXTURE_SHOPS_RESPONSE,
} from "./shopFixtures";
import { draftFromShop, emptyDraft } from "./shopModel";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <StoreShopsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.listStoreShops.mockResolvedValue([...FIXTURE_SHOPS_RESPONSE]);
  api.listStoreProducts.mockResolvedValue([...FIXTURE_PRODUCTS]);
  api.updateStoreShop.mockResolvedValue(FIXTURE_LIST[0]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("StoreShopsPage: drawn states", () => {
  it("1A Shops", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("GadgetHub TH")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Shops" }),
    ).toBeTruthy();
    expect(screen.getByText("StyleMart ID")).toBeTruthy();
    expect(screen.getByText("gadgethub")).toBeTruthy();
    expect(screen.getByText("Shown")).toBeTruthy();
    expect(screen.getByText("Hidden")).toBeTruthy();
    expect(screen.getByText("support@gogocash.co")).toBeTruthy();
    expect(screen.getByText("Live")).toBeTruthy();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByText(/GoGoCash sends every order/i)).toBeTruthy();
    expect(screen.queryByText(/Sends orders/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Make a shop" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit GadgetHub TH" }),
    ).toBeTruthy();
    // Brand without a shop stays off the list.
    expect(screen.queryByText("FreshBite VN")).toBeNull();
  });

  it("1B Make a shop", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Make a shop" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Make a shop" }));
    const panel = screen.getByRole("dialog", { name: "Make a shop" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Brand")).toHaveValue("");
    expect(within(panel).getByLabelText("Link name")).toHaveValue("");
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
    expect(
      within(panel).getByRole("switch", { name: "Shown to members" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(within(panel).getByRole("button", { name: "Save" })).toBeTruthy();
    expect(emptyDraft().shown).toBe(true);
  });

  it("1C A shop on edit mode", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit GadgetHub TH" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit GadgetHub TH" }));
    const panel = screen.getByRole("dialog", { name: "GadgetHub TH" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Brand")).toHaveValue("GadgetHub TH");
    expect(within(panel).getByLabelText("Brand")).toBeDisabled();
    expect(within(panel).getByLabelText("Link name")).toHaveValue("gadgethub");
    expect(within(panel).getByLabelText("Help email (optional)")).toHaveValue(
      "support@gogocash.co",
    );
    expect(within(panel).getByText(/Last saved/i)).toBeTruthy();
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
    expect(
      within(panel).getByRole("switch", { name: "Shown to members" }),
    ).toHaveAttribute("aria-checked", "true");
  });

  it("1D Hide a shop", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Hide GadgetHub TH" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Hide GadgetHub TH" }));
    expect(
      screen.getByRole("heading", { name: "Hide GadgetHub TH?" }),
    ).toBeTruthy();
    expect(screen.getByText(/Wireless earbuds/i)).toBeTruthy();
    expect(screen.getByText(/Members stop seeing GadgetHub TH/i)).toBeTruthy();
    const confirmButtons = screen.getAllByRole("button", {
      name: "Hide GadgetHub TH",
    });
    await user.click(confirmButtons[confirmButtons.length - 1]!);
    await waitFor(() => {
      expect(api.updateStoreShop).toHaveBeenCalledWith("cs1", {
        shop_visible: false,
      });
    });
  });

  it("1E Could not save", () => {
    render(
      <StoreShopsPanel
        open
        mode="edit"
        draft={draftFromShop(FIXTURE_LIST[0]!)}
        brandOptions={[]}
        onChange={() => {}}
        onClose={() => {}}
        onSave={() => {}}
        error={FIXTURE_COULD_NOT_SAVE}
        linkNameCheckWaiting={false}
      />,
    );
    expect(screen.getByText(FIXTURE_COULD_NOT_SAVE)).toBeTruthy();
  });
});

describe("StoreShopsPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no edit or decision control", async () => {
    perms.role = "viewer";
    perms.denied.add("catalog:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("GadgetHub TH")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Make a shop" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit GadgetHub TH" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Hide GadgetHub TH" }),
    ).toBeNull();
  });

  it("country team view is read-only", async () => {
    perms.canMutateGlobal = false;
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("GadgetHub TH")).toBeTruthy();
    });
    expect(
      screen.getByText(/Country teams cannot change worldwide store shops/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make a shop" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit GadgetHub TH" }),
    ).toBeNull();
  });

  it("a server refusal shows its words", async () => {
    const user = userEvent.setup();
    api.updateStoreShop.mockRejectedValue({
      response: {
        data: { message: "Shop slug already exists" },
      },
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit GadgetHub TH" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit GadgetHub TH" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText("Shop slug already exists")).toBeTruthy();
    });
  });

  it("Esc closes the edit panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit StyleMart ID" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit StyleMart ID" }));
    expect(screen.getByRole("dialog", { name: "StyleMart ID" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "StyleMart ID" })).toBeNull();
    });
  });

  it("empty list shows Make a shop", async () => {
    api.listStoreShops.mockResolvedValue([] as CatalogShop[]);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No shops yet")).toBeTruthy();
    });
    expect(
      screen.getByText("Make a shop to put a brand in the GoGoCash store."),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Make a shop" }).length,
    ).toBeGreaterThan(0);
  });
});

describe("StoreShopsPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per shop under the page's h1, with its status, facts and Edit and Hide", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Shops" });
    expect(screen.queryByRole("table")).toBeNull();
    // A brand that is not a shop yet is not a row.
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      FIXTURE_LIST.length,
    );

    const card = stackedCard(list, "Shop GadgetHub TH");
    expect(card.heading.tagName).toBe("H2");
    expect(within(card.status()).getByText("Live")).toBeTruthy();
    expect(card.fact("shown").textContent).toBe("Shown");
    expect(card.fact("help").textContent).toBe("support@gogocash.co");
    expect(
      within(card.actions()).getByRole("button", { name: "Hide GadgetHub TH" }),
    ).toBeTruthy();
    // A hidden shop offers no Hide.
    const hidden = stackedCard(list, "Shop StyleMart ID");
    expect(
      within(hidden.actions()).queryByRole("button", {
        name: "Hide StyleMart ID",
      }),
    ).toBeNull();

    await user.click(
      within(card.actions()).getByRole("button", { name: "Edit GadgetHub TH" }),
    );
    expect(screen.getByRole("dialog", { name: "GadgetHub TH" })).toBeTruthy();
  });

  it("gives a viewer cards with no action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    perms.denied.add("catalog:manage");
    renderPage();
    const list = await screen.findByRole("list", { name: "Shops" });
    expect(() => stackedCard(list, "Shop GadgetHub TH").actions()).toThrow();
  });

  it("tells two shops of one brand name apart by their shop slug (review round 1, L1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    api.listStoreShops.mockResolvedValue([
      FIXTURE_LIST[0],
      {
        ...FIXTURE_LIST[0],
        _id: "cs9",
        brand_slug: "gadgethub-th-2",
        shop_slug: "gadgethub-2",
      },
      FIXTURE_LIST[1],
    ]);
    renderPage();
    const list = await screen.findByRole("list", { name: "Shops" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => cardParts(item).heading.textContent),
    ).toEqual([
      "Shop GadgetHub TH, gadgethub",
      "Shop GadgetHub TH, gadgethub-2",
      "Shop StyleMart ID",
    ]);
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await screen.findByRole("table", { name: "Shops" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Shops" })).toBeNull();
  });
});
