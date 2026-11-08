// @vitest-environment happy-dom
/**
 * Inventory redesign (#4260): one render test per drawn state 1A–1D, plus
 * viewer permission gate.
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

const api = vi.hoisted(() => ({
  getCatalogProducts: vi.fn(),
  saveCatalogProductStock: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getCatalogProducts: api.getCatalogProducts,
  saveCatalogProductStock: api.saveCatalogProductStock,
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

import InventoryPage from "./InventoryPage";
import {
  FIXTURE_INVENTORY,
  FIXTURE_NOTHING_SOLD_OUT,
  FIXTURE_STALE_CURRENT,
  FIXTURE_STALE_ERROR,
  FIXTURE_STALE_MESSAGE,
} from "./inventoryFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <InventoryPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.getCatalogProducts.mockResolvedValue(structuredClone(FIXTURE_INVENTORY));
  api.saveCatalogProductStock.mockResolvedValue(FIXTURE_INVENTORY[0]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("InventoryPage: drawn states", () => {
  it("1A Inventory", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Wireless earbuds")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Inventory" }),
    ).toBeTruthy();
    expect(screen.getAllByText("Phone case").length).toBeGreaterThan(0);
    expect(screen.getByText("Cotton tote bag")).toBeTruthy();
    expect(screen.getAllByText("Sold out").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Running low").length).toBeGreaterThan(0);
    expect(screen.getByText("Size L")).toBeTruthy();
    expect(screen.getByLabelText(/In stock for Wireless earbuds/)).toBeTruthy();
    expect(screen.getByText("Held for orders")).toBeTruthy();
    expect(api.getCatalogProducts).toHaveBeenCalledWith({ limit: 100 });
  });

  it("1B Stock changed, not saved", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByLabelText(/In stock for Wireless earbuds/),
      ).toBeTruthy();
    });
    const field = screen.getByLabelText(/In stock for Wireless earbuds/);
    await user.clear(field);
    await user.type(field, "50");
    await waitFor(() => {
      expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
    });
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save stock" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
    expect(field.className).toMatch(/ring-ggc-accent/);
  });

  it("1C Nothing sold out", async () => {
    api.getCatalogProducts.mockResolvedValue(
      structuredClone(FIXTURE_NOTHING_SOLD_OUT),
    );
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Wireless earbuds")).toBeTruthy();
    });
    await user.selectOptions(screen.getByLabelText("Stock"), "sold_out");
    await waitFor(() => {
      expect(screen.getByText("Nothing sold out")).toBeTruthy();
    });
    expect(
      screen.getByText(/Every size still has stock available/),
    ).toBeTruthy();
  });

  it("1D Could not save", async () => {
    api.saveCatalogProductStock.mockRejectedValue(FIXTURE_STALE_ERROR);
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByLabelText(/In stock for Wireless earbuds/),
      ).toBeTruthy();
    });
    const field = screen.getByLabelText(/In stock for Wireless earbuds/);
    await user.clear(field);
    await user.type(field, "50");
    await user.click(screen.getByRole("button", { name: "Save stock" }));
    await waitFor(() => {
      expect(screen.getByText(FIXTURE_STALE_MESSAGE)).toBeTruthy();
    });
    expect(screen.getByLabelText(/In stock for Wireless earbuds/)).toHaveValue(
      FIXTURE_STALE_CURRENT.variants["GH-EAR-001"],
    );
  });

  it("viewer analyst@gogocash.co sees no edit or decision control", async () => {
    perms.role = "viewer";
    perms.denied.add("catalog:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Wireless earbuds")).toBeTruthy();
    });
    expect(screen.queryByLabelText(/In stock for/)).toBeNull();
    expect(screen.queryByLabelText("Unsaved changes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save stock" })).toBeNull();
    expect(screen.getByText("42")).toBeTruthy();
  });

  it("shows the server's words on a non-conflict refusal", async () => {
    api.saveCatalogProductStock.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        message: "You don't have permission to do that.",
      },
    });
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByLabelText(/In stock for Wireless earbuds/),
      ).toBeTruthy();
    });
    const field = screen.getByLabelText(/In stock for Wireless earbuds/);
    await user.clear(field);
    await user.type(field, "50");
    await user.click(screen.getByRole("button", { name: "Save stock" }));
    await waitFor(() => {
      expect(
        screen.getByText("You don't have permission to do that."),
      ).toBeTruthy();
    });
  });
});

describe("InventoryPage: discard", () => {
  it("Discard puts the in-stock value back", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByLabelText(/In stock for Wireless earbuds/),
      ).toBeTruthy();
    });
    const field = screen.getByLabelText(/In stock for Wireless earbuds/);
    await user.clear(field);
    await user.type(field, "99");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => {
      expect(field).toHaveValue(42);
    });
    expect(screen.queryByLabelText("Unsaved changes")).toBeNull();
  });
});

describe("InventoryPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per stock row under the page's h1, told apart by SKU, with in stock, held and available", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Inventory" });
    expect(screen.queryByRole("table")).toBeNull();

    const card = stackedCard(list, "Wireless earbuds · Black (GH-EAR-001)");
    expect(card.heading.tagName).toBe("H2");
    expect(
      within(card.fact("in_stock")).getByLabelText(
        /In stock for Wireless earbuds/,
      ),
    ).toHaveValue(42);
    expect(card.fact("held").textContent).toBe("3");
    expect(card.fact("available").textContent).toBeTruthy();
    // Nothing on an inventory card is an action: the field is a fact.
    expect(() => card.actions()).toThrow();
  });

  it("keeps an unsaved stock change when the window crosses 768px", async () => {
    const viewport = stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Inventory" });
    const field = within(
      stackedCard(list, "Wireless earbuds · Black (GH-EAR-001)").fact(
        "in_stock",
      ),
    ).getByLabelText(/In stock for Wireless earbuds/);
    await user.clear(field);
    await user.type(field, "50");
    expect(screen.getByText("1 unsaved change")).toBeTruthy();

    act(() => viewport.resize(1024));
    expect(
      await screen.findByRole("table", { name: "Inventory" }),
    ).toBeTruthy();
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
    expect(screen.getByLabelText(/In stock for Wireless earbuds/)).toHaveValue(
      50,
    );
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Inventory" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Inventory" })).toBeNull();
  });
});

describe("InventoryPage: Show on page 1 (#5707)", () => {
  it("draws the rows the chosen size says, also with a stock change not saved yet", async () => {
    const first = FIXTURE_INVENTORY[0]!;
    api.getCatalogProducts.mockResolvedValue(
      Array.from({ length: 60 }, (_, i) => {
        const sku = `SKU-${String(i).padStart(2, "0")}`;
        return {
          ...first,
          _id: `inv${String(i).padStart(4, "0")}`,
          title: `Stock item ${String(i).padStart(2, "0")}`,
          slug: `stock-item-${i}`,
          default_sku: sku,
          variants: [{ ...first.variants[0]!, sku }],
        };
      }),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Inventory" });
    // An unsaved change keeps the draft, so only the size can redraw the page.
    fireEvent.change(
      await screen.findByLabelText(/In stock for Stock item 00/),
      {
        target: { value: "7" },
      },
    );
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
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
