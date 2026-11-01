// @vitest-environment happy-dom
/**
 * Category redesign (#4220): boards 1A–1F plus country-team read-only.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  canMutateGlobal: true as boolean | undefined,
}));

vi.mock("./categoryApi", () => ({
  listCategories: api.listCategories,
  createCategory: api.createCategory,
  updateCategory: api.updateCategory,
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

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CategoryPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.canMutateGlobal = true;
  api.listCategories.mockResolvedValue([...FIXTURE_LIST]);
  api.createCategory.mockResolvedValue({
    ...FIXTURE_WITH_BANNER,
    _id: "cat-new",
    name: "Travel",
  });
  api.updateCategory.mockResolvedValue({ ok: true });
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
  });

  it("1B One on edit mode", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Edit Fashion" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit Fashion" }));
    const panel = screen.getByRole("dialog", { name: "Fashion" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Name")).toHaveValue("Fashion");
    expect(
      within(panel).getAllByText("Waiting on the server").length,
    ).toBeGreaterThanOrEqual(2);
    expect(within(panel).getByText("The same in every country.")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Save" })).toBeTruthy();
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
});
