// @vitest-environment happy-dom
/**
 * Store products redesign (#4259): one render test per drawn state 1A–1E,
 * plus the viewer permission gate.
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

import { FIXTURE_PRODUCTS_1A, FIXTURE_SHOPS } from "./productFixtures";
import { DUPLICATE_SKU_MESSAGE } from "./productModel";

const api = vi.hoisted(() => ({
  listStoreProducts: vi.fn(),
  listStoreShops: vi.fn(),
  createStoreProduct: vi.fn(),
  updateStoreProduct: vi.fn(),
  archiveStoreProduct: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("./productApi", () => ({
  listStoreProducts: api.listStoreProducts,
  listStoreShops: api.listStoreShops,
  createStoreProduct: api.createStoreProduct,
  updateStoreProduct: api.updateStoreProduct,
  archiveStoreProduct: api.archiveStoreProduct,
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

import StoreProductsPage from "./StoreProductsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { cardParts, stackedCard } from "@/redesign/testing/stackedCards";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <StoreProductsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.listStoreProducts.mockResolvedValue([...FIXTURE_PRODUCTS_1A]);
  api.listStoreShops.mockResolvedValue([...FIXTURE_SHOPS]);
  api.createStoreProduct.mockResolvedValue(FIXTURE_PRODUCTS_1A[0]);
  api.updateStoreProduct.mockResolvedValue(FIXTURE_PRODUCTS_1A[0]);
  api.archiveStoreProduct.mockResolvedValue({
    ...FIXTURE_PRODUCTS_1A[0],
    status: "archived",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("StoreProductsPage: drawn states", () => {
  it("1A Products", async () => {
    renderPage();
    expect(await screen.findByText("Wireless earbuds")).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 1, name: "Products" }),
    ).toBeTruthy();
    expect(screen.getByText("GH-EAR-001")).toBeTruthy();
    expect(screen.getByText("Phone case")).toBeTruthy();
    expect(screen.getByText("2 sizes")).toBeTruthy();
    expect(screen.getByText("Cotton tote bag")).toBeTruthy();
    expect(screen.getByText("1,490.00 THB")).toBeTruthy();
    expect(screen.getByText("Sold out")).toBeTruthy();
    expect(screen.getAllByText("Live").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Draft").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Add a product" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit Wireless earbuds" }),
    ).toBeTruthy();
  });

  it("1B A product on edit mode", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Wireless earbuds" }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Wireless earbuds",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Back to products" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
    expect(screen.getByLabelText("Name")).toHaveValue("Wireless earbuds");
    const prices = screen.getAllByLabelText("Price");
    expect(prices[0]).toHaveValue("1490.00");
    expect(screen.getByLabelText("SKU")).toHaveValue("GH-EAR-001");
    expect(screen.getByRole("checkbox", { name: "Live" })).toBeChecked();
    expect(screen.getAllByText("Waiting on the server").length).toBeGreaterThan(
      0,
    );
    expect(screen.getByLabelText("Pictures")).toBeDisabled();
    expect(screen.getByLabelText("Price before")).toBeDisabled();
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Wireless earbuds pro");
    expect(
      await screen.findByRole("region", { name: "Unsaved changes" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save product" })).toBeTruthy();
  });

  it("1C Archive a product", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Wireless earbuds" }),
    );
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    expect(
      screen.getByRole("heading", { name: "Archive Wireless earbuds?" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Members stop seeing this product in the store/i),
    ).toBeTruthy();
    const confirmButtons = screen.getAllByRole("button", {
      name: "Archive Wireless earbuds",
    });
    await user.click(confirmButtons[confirmButtons.length - 1]!);
    await waitFor(() => {
      expect(api.archiveStoreProduct).toHaveBeenCalledWith(
        "665f0c0ffee00000000000e1",
      );
    });
  });

  it("1D No products match", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Wireless earbuds");
    await user.type(
      screen.getByRole("searchbox", { name: "Search products" }),
      "zzzz-no-match",
    );
    expect(await screen.findByText("No products match")).toBeTruthy();
    expect(
      screen.getByText(
        /Nothing matches these filters. Clear them to see every product/,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  it("1E Could not save", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Phone case" }),
    );
    const skuFields = await screen.findAllByLabelText("SKU");
    expect(skuFields).toHaveLength(2);
    await user.clear(skuFields[1]!);
    await user.type(skuFields[1]!, "GH-CASE-RED");
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Phone case dup");
    await user.click(screen.getByRole("button", { name: "Save product" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      DUPLICATE_SKU_MESSAGE,
    );
    expect(api.updateStoreProduct).not.toHaveBeenCalled();
  });
});

describe("StoreProductsPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no edit or decision control", async () => {
    perms.role = "viewer";
    perms.denied.add("catalog:manage");
    renderPage();
    expect(await screen.findByText("Wireless earbuds")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a product" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit Wireless earbuds" }),
    ).toBeNull();
  });

  it("country team without global mutate sees the list only", async () => {
    perms.canMutateGlobal = false;
    renderPage();
    expect(await screen.findByText("Wireless earbuds")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a product" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit Wireless earbuds" }),
    ).toBeNull();
  });

  it("a server refusal shows its words", async () => {
    const user = userEvent.setup();
    api.updateStoreProduct.mockRejectedValue({
      response: {
        data: { message: "Country scope cannot mutate global catalog" },
      },
    });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Wireless earbuds" }),
    );
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Renamed earbuds");
    await user.click(screen.getByRole("button", { name: "Save product" }));
    await waitFor(() => {
      expect(
        screen.getByText("Country scope cannot mutate global catalog"),
      ).toBeTruthy();
    });
  });

  it("Add a product opens the full-page editor", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Add a product" }),
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "New product" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(screen.getAllByLabelText("Price")[0]).toHaveValue("100.00");
    expect(screen.getByLabelText("Shop")).toHaveValue("cs1");
  });
});

describe("StoreProductsPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per product under the page's h1, with its status, shop, price, stock and Edit", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Products" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      FIXTURE_PRODUCTS_1A.length,
    );

    const card = stackedCard(list, "Product Wireless earbuds");
    expect(card.heading.tagName).toBe("H2");
    expect(within(card.status()).getByText("Live")).toBeTruthy();
    expect(card.fact("shop").textContent).toBe("gadgethub");
    expect(card.fact("price").textContent).toBe("1,490.00 THB");
    expect(card.fact("available").textContent).toBeTruthy();
    // Sold out says so on the card's face, in the Available fact.
    expect(
      stackedCard(list, "Product Cotton tote bag").fact("available")
        .textContent,
    ).toContain("Sold out");

    await user.click(
      within(card.actions()).getByRole("button", {
        name: "Edit Wireless earbuds",
      }),
    );
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Wireless earbuds",
      }),
    ).toBeTruthy();
  });

  it("gives a viewer cards with no action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    perms.denied.add("catalog:manage");
    renderPage();
    const list = await screen.findByRole("list", { name: "Products" });
    expect(() =>
      stackedCard(list, "Product Wireless earbuds").actions(),
    ).toThrow();
  });

  it("tells two products with one title apart by their SKU, else their slug (review round 1, L1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    api.listStoreProducts.mockResolvedValue([
      FIXTURE_PRODUCTS_1A[0],
      {
        ...FIXTURE_PRODUCTS_1A[0],
        _id: "665f0c0ffee00000000000e9",
        slug: "wireless-earbuds-pro",
        default_sku: "GH-EAR-002",
      },
      {
        ...FIXTURE_PRODUCTS_1A[0],
        _id: "665f0c0ffee00000000000ea",
        slug: "wireless-earbuds-no-sku",
        default_sku: "",
      },
    ]);
    renderPage();
    const list = await screen.findByRole("list", { name: "Products" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => cardParts(item).heading.textContent),
    ).toEqual([
      "Product Wireless earbuds, SKU GH-EAR-001",
      "Product Wireless earbuds, SKU GH-EAR-002",
      // No SKU of its own: the product's slug, which the server keeps unique.
      "Product Wireless earbuds, wireless-earbuds-no-sku",
    ]);
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await screen.findByRole("table", { name: "Products" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Products" })).toBeNull();
  });
});

describe("StoreProductsPage: Show on page 1 (#5707)", () => {
  it("draws the rows the chosen size says, without pressing Next first", async () => {
    api.listStoreProducts.mockResolvedValue(
      Array.from({ length: 60 }, (_, i) => ({
        ...FIXTURE_PRODUCTS_1A[0],
        _id: `p${String(i).padStart(4, "0")}`,
        title: `Product item ${String(i).padStart(2, "0")}`,
        slug: `product-item-${i}`,
        sku: `SKU-${i}`,
      })),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Products" });
    await screen.findByText("Product item 00");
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
