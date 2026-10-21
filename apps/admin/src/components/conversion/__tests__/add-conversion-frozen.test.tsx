// @vitest-environment happy-dom
/**
 * #3114 S1 (owner decision 2 Oct 2026, epic #3127): orders come only from
 * partner records, so "Add conversion" is no longer a way to create one.
 *
 * Pinned here from the operator's side, as a superadmin — the only role that
 * ever saw the entry points: no sidebar row, no sub-nav tab, and an old
 * bookmark to /conversion/add explains the change instead of showing a form
 * that the API now refuses with 410 ADD_CONVERSION_FROZEN.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/rbac";

const navState = { pathname: "/conversion" };

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "superadmin",
    can: (_p: Permission) => true,
    canAny: () => true,
    ready: true,
    role: "superadmin",
    rolesLoaded: true,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/context/SidebarContext", () => ({
  useSidebar: () => ({
    isExpanded: true,
    isMobileOpen: false,
    isHovered: false,
    setIsHovered: vi.fn(),
    toggleMobileSidebar: vi.fn(),
  }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ prefetchQuery: vi.fn() }),
}));

vi.mock("@/lib/query/offersQueries", () => ({
  DEFAULT_OFFERS_LIST_QUERY: {},
  fetchOffersList: vi.fn(),
  offersListQueryKey: () => ["offers"],
}));

import AddConversionPage from "@/app/(admin)/(others-pages)/conversion/add/page";
import AppSidebarContent from "@/layout/AppSidebarContent";
import ConversionSubNav from "../ConversionSubNav";

// vitest globals are off, so testing-library's auto-cleanup never registers.
afterEach(() => {
  cleanup();
  navState.pathname = "/conversion";
});

function conversionMenu(): HTMLElement {
  const node = screen.getByText("Conversion Management").closest("li");
  if (!node) throw new Error('no menu entry for "Conversion Management"');
  return node as HTMLElement;
}

describe("Add conversion is frozen (#3114)", () => {
  it("the sidebar offers no Add conversion row, even to a superadmin", () => {
    render(<AppSidebarContent isSubItemActive={() => false} />);

    const menu = conversionMenu();
    // The menu itself still renders for this operator.
    expect(
      within(menu).getByRole("link", { name: "Refresh from partner" }),
    ).toBeInTheDocument();
    expect(
      within(menu).queryByRole("link", { name: "Add conversion" }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/conversion/add"]')).toBeNull();
  });

  it("the conversion sub-nav has no Add conversion tab, even for a superadmin", () => {
    render(<ConversionSubNav />);

    expect(
      screen.getByRole("tab", { name: "Conversion Lists" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "Add conversion" }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/conversion/add"]')).toBeNull();
  });

  it("an old link to /conversion/add explains the change instead of showing the form", async () => {
    navState.pathname = "/conversion/add";
    const page = await AddConversionPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    const { container } = render(page);

    expect(
      screen.getByText(/Orders come only from partner records\./),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create Reward" })).toHaveAttribute(
      "href",
      "/reward",
    );
    expect(container.querySelector("form")).toBeNull();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /add conversion/i }),
    ).not.toBeInTheDocument();
  });
});
