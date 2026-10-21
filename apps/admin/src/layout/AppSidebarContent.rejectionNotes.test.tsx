// @vitest-environment happy-dom
/**
 * #3131 — Conversion Management › Rejection notes is reachable from the
 * sidebar and the conversion sub-nav, for an operator who holds
 * conversion:view: the gate `src/proxy.ts` applies to every /conversion page.
 * The list itself is HQ-only on the API; the page says so to a market admin.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/rbac";
import { permissionForRoute } from "@/lib/rbac";

const permissionState = { can: (_p: Permission) => true };
const navState = { pathname: "/dashboard" };

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (p: Permission) => permissionState.can(p),
    canAny: () => true,
    ready: true,
    role: "viewer",
    apiRole: "viewer",
    rolesLoaded: true,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
  useSearchParams: () => new URLSearchParams(),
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

import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import AppSidebarContent from "./AppSidebarContent";

const PATH = "/conversion/rejection-notes";

function conversionMenu(): HTMLElement {
  const node = screen.getByText("Conversion Management").closest("li");
  if (!node) throw new Error('no menu entry for "Conversion Management"');
  return node as HTMLElement;
}

beforeEach(() => {
  permissionState.can = () => true;
  navState.pathname = "/dashboard";
});

// vitest globals are off, so testing-library's auto-cleanup never registers.
afterEach(() => {
  cleanup();
});

describe("sidebar > Conversion Management > Rejection notes", () => {
  it("is gated by conversion:view, like the route guard", () => {
    expect(permissionForRoute(PATH)).toBe("conversion:view");
  });

  it("lists the page for a viewer with conversion:view", () => {
    permissionState.can = (p) => p === "conversion:view";
    render(<AppSidebarContent isSubItemActive={() => false} />);

    const link = within(conversionMenu()).getByRole("link", {
      name: "Rejection notes",
    });
    expect(link).toHaveAttribute("href", PATH);
  });

  it("hides the page from an operator without conversion:view", () => {
    permissionState.can = (p) => p !== "conversion:view";
    render(<AppSidebarContent isSubItemActive={() => false} />);

    expect(screen.queryByRole("link", { name: "Rejection notes" })).toBeNull();
  });
});

describe("ConversionSubNav > Rejection notes tab", () => {
  it("marks only the Rejection notes tab active on its page", () => {
    navState.pathname = PATH;
    render(<ConversionSubNav />);

    const tab = screen.getByRole("tab", { name: "Rejection notes" });
    expect(tab).toHaveAttribute("href", PATH);
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("tab", { name: "Conversion Lists" }),
    ).toHaveAttribute("aria-selected", "false");
  });
});
