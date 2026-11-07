// @vitest-environment happy-dom
/**
 * Category redesign (#4220): boards 1A–1F plus country-team read-only,
 * brand counts from summary, and drag order save.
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

const api = vi.hoisted(() => ({
  listCategories: vi.fn(),
  listCategoryBrandCounts: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  saveCategoryOrder: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  canMutateGlobal: true as boolean | undefined,
}));

vi.mock("./categoryApi", () => ({
  listCategories: api.listCategories,
  listCategoryBrandCounts: api.listCategoryBrandCounts,
  createCategory: api.createCategory,
  updateCategory: api.updateCategory,
  saveCategoryOrder: api.saveCategoryOrder,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email: "admin@gogocash.co",
        role: "admin",
        apiRole: "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: "approver",
    role: "admin",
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

import CategoryPage from "./CategoryPage";
import {
  FIXTURE_COULD_NOT_LOAD,
  FIXTURE_LIST,
  FIXTURE_WITH_BANNER,
} from "./categoryFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <CategoryPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.canMutateGlobal = true;
  api.listCategories.mockResolvedValue([...FIXTURE_LIST]);
  api.listCategoryBrandCounts.mockResolvedValue({
    "cat-fashion": 12,
    "cat-food": 3,
  });
  api.createCategory.mockResolvedValue({
    ...FIXTURE_WITH_BANNER,
    _id: "cat-new",
    name: "Travel",
  });
  api.updateCategory.mockResolvedValue({ ok: true });
  api.saveCategoryOrder.mockResolvedValue(["cat-food", "cat-fashion"]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CategoryPage: drawn states", () => {
  it("1A Category", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Fashion")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Category" }),
    ).toBeTruthy();
    expect(screen.getByText("Food")).toBeTruthy();
    expect(screen.getByText("No banner yet")).toBeTruthy();
    expect(screen.getByText(/lack a banner/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a category" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Fashion" })).toBeTruthy();
    expect(
      screen.getByRole("list", { name: "Categories in browse order" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /Move Fashion, position 1 of 2/i,
      }),
    ).toBeTruthy();
  });

  it("1B One on edit mode shows live brand count", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Edit Fashion" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit Fashion" }));
    const panel = screen.getByRole("dialog", { name: "Fashion" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Name")).toHaveValue("Fashion");
    expect(within(panel).getByText("12 brands")).toBeTruthy();
    expect(within(panel).getByText("Waiting on the server")).toBeTruthy();
    expect(within(panel).getByText("The same in every country.")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("1B greys brand count when the summary has not answered", async () => {
    api.listCategoryBrandCounts.mockReturnValue(new Promise(() => undefined));
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Edit Fashion" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit Fashion" }));
    const panel = screen.getByRole("dialog", { name: "Fashion" });
    expect(
      within(panel).getAllByText("Waiting on the server").length,
    ).toBeGreaterThanOrEqual(2);
    expect(within(panel).getByText("How many brands are in it")).toBeTruthy();
  });

  it("1C Add, name already used", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add a category" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Add a category" }));
    const panel = screen.getByRole("dialog", { name: "Add a category" });
    await user.type(within(panel).getByLabelText("Name"), "Fashion");
    expect(within(panel).getByText("This name is already used.")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("1D Saved", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Edit Fashion" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit Fashion" }));
    const panel = screen.getByRole("dialog", { name: "Fashion" });
    await user.clear(within(panel).getByLabelText("Name"));
    await user.type(within(panel).getByLabelText("Name"), "Fashion week");
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.updateCategory).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByText(/Saved Fashion week/i)).toBeTruthy();
    });
  });

  // A search with no match is a filtered list: it says so and offers Clear
  // filters, never "No categories yet" with Add a category (#5812 review r3,
  // L7).
  it("a search with no match says so and offers Clear filters, which empties the search and lists every category again (#5812 review r3, L7)", async () => {
    const user = userEvent.setup();
    api.listCategories.mockImplementation(async (search: string) =>
      search ? [] : [...FIXTURE_LIST],
    );
    renderPage();
    const box = await screen.findByRole("searchbox", {
      name: "Search categories",
    });
    await screen.findByRole("list", { name: "Categories in browse order" });
    await user.type(box, "zzz");
    expect(await screen.findByText("No category matches")).toBeTruthy();
    expect(screen.queryByText("No categories yet")).toBeNull();
    // Only the header's Add a category: the box offers none.
    expect(
      screen.getAllByRole("button", { name: "Add a category" }),
    ).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(box).toHaveValue("");
    expect(
      await screen.findByRole("list", { name: "Categories in browse order" }),
    ).toBeTruthy();
    expect(screen.queryByText("No category matches")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("with no category at all > No categories yet and no Clear filters (#5812 review r3, L7)", async () => {
    api.listCategories.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No categories yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("1E Loading", () => {
    api.listCategories.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByText("Loading categories")).toBeTruthy();
  });

  it("1F Could not load", async () => {
    api.listCategories.mockRejectedValue(new Error(FIXTURE_COULD_NOT_LOAD));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Could not load categories/i)).toBeTruthy();
    });
    expect(screen.getByText(FIXTURE_COULD_NOT_LOAD)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/i })).toBeTruthy();
  });

  it("country teams hide Add and Edit", async () => {
    perms.canMutateGlobal = false;
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Fashion")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Add a category" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Fashion" })).toBeNull();
    expect(
      screen.getByText(/Country teams cannot change worldwide categories/i),
    ).toBeTruthy();
  });

  it("drag order saves through PUT category-order", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: /Move Fashion, position 1 of 2/i,
        }),
      ).toBeTruthy();
    });
    screen
      .getByRole("button", { name: /Move Fashion, position 1 of 2/i })
      .focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => {
      expect(api.saveCategoryOrder).toHaveBeenCalledWith([
        "cat-food",
        "cat-fashion",
      ]);
    });
    await waitFor(() => {
      expect(screen.getByText(/Category order saved/i)).toBeTruthy();
    });
  });
});
