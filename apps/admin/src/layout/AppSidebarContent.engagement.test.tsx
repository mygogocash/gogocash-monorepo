// @vitest-environment happy-dom
/**
 * Banner › Flash Sale and Banner › Floating widget (v2 Home engagement) are
 * reachable from both the sidebar and the in-banner sub-nav, and only for an
 * operator who holds banner:view — the same gate the API applies to the reads.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/rbac";

const permissionState = { can: (_p: Permission) => true };
const navState = { pathname: "/dashboard" };

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (p: Permission) => permissionState.can(p),
    canAny: () => true,
    ready: true,
    role: "admin",
    rolesLoaded: true,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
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

import BannerSubNav from "@/components/banner/BannerSubNav";
import AppSidebarContent from "./AppSidebarContent";

const ENGAGEMENT_PAGES: Array<[string, string]> = [
  ["Flash Sale", "/banner/flash-sale"],
  ["Floating widget", "/banner/floating-widget"],
];

function bannerMenu(): HTMLElement {
  const node = screen.getByText("Banner Management").closest("li");
  if (!node) throw new Error('no menu entry for "Banner Management"');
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

describe("sidebar > Banner Management engagement pages", () => {
  it.each(ENGAGEMENT_PAGES)(
    "lists %s under Banner Management for banner:view",
    (label, href) => {
      permissionState.can = (p) => p === "banner:view";
      render(<AppSidebarContent isSubItemActive={() => false} />);

      const link = within(bannerMenu()).getByRole("link", { name: label });
      expect(link).toHaveAttribute("href", href);
    },
  );

  it("hides both pages from an operator without banner:view", () => {
    permissionState.can = (p) => p !== "banner:view";
    render(<AppSidebarContent isSubItemActive={() => false} />);

    for (const [label] of ENGAGEMENT_PAGES) {
      expect(screen.queryByRole("link", { name: label })).toBeNull();
    }
  });
});

describe("BannerSubNav > engagement tabs", () => {
  it("links to both pages after the existing banner tabs", () => {
    render(<BannerSubNav />);

    const labels = screen.getAllByRole("link").map((node) => node.textContent);
    expect(labels).toEqual([
      "Home Page Banner",
      "Page Banners",
      "Modal popups",
      "Popup status",
      "Flash Sale",
      "Floating widget",
    ]);
    for (const [label, href] of ENGAGEMENT_PAGES) {
      expect(screen.getByRole("link", { name: label })).toHaveAttribute(
        "href",
        href,
      );
    }
  });

  it.each(ENGAGEMENT_PAGES)(
    "marks %s as the active tab on its own page",
    (label, href) => {
      navState.pathname = href;
      render(<BannerSubNav />);

      expect(screen.getByRole("link", { name: label }).className).toContain(
        "border-brand-500",
      );
      expect(
        screen.getByRole("link", { name: "Home Page Banner" }).className,
      ).not.toContain("border-brand-500");
    },
  );
});
