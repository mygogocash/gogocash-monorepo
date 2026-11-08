// @vitest-environment happy-dom
/**
 * A sidebar menu left with exactly one visible item is a dropdown that hides
 * nothing — one click to open, one click to arrive. It should render as a plain
 * link instead, the way Legal / Platform Dashboard already do.
 *
 * The collapse must run AFTER permission filtering, so it can never surface a
 * page the operator is not allowed to see.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/rbac";

const permissionState: {
  can: (p: Permission) => boolean;
  apiRole?: string;
} = { can: (_p: Permission) => true };

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: permissionState.apiRole,
    can: (p: Permission) => permissionState.can(p),
    canAny: () => true,
    ready: true,
    role: "admin",
    rolesLoaded: true,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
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

import AppSidebarContent from "./AppSidebarContent";

function renderSidebar() {
  return render(<AppSidebarContent isSubItemActive={() => false} />);
}

/** The <li> that holds a top-level menu entry with this label. */
function menuEntry(label: string): HTMLElement {
  const node = screen.getByText(label).closest("li");
  if (!node) throw new Error(`no menu entry for "${label}"`);
  return node as HTMLElement;
}

beforeEach(() => {
  permissionState.can = () => true;
  permissionState.apiRole = undefined;
});

// vitest's globals are off here, so testing-library's auto-cleanup never
// registers — without this each render stacks another sidebar into document.body
// and every query matches twice.
afterEach(() => {
  cleanup();
});

describe("sidebar > a menu with a single visible sub-item", () => {
  it("renders as a plain link to that page, keeping the parent menu name", () => {
    renderSidebar();

    const entry = menuEntry("Withdraw Management");
    const link = within(entry).getByRole("link");

    expect(link).toHaveAttribute("href", "/withdraw");
    expect(within(entry).queryByRole("button")).toBeNull();
  });

  it("collapses every single-sub-item menu to its one destination", () => {
    renderSidebar();

    const expected: Array<[string, string]> = [
      ["Withdraw Management", "/withdraw"],
      ["Social Login", "/auth-providers"],
    ];

    for (const [label, href] of expected) {
      const entry = menuEntry(label);
      expect(within(entry).getByRole("link")).toHaveAttribute("href", href);
      expect(within(entry).queryByRole("button")).toBeNull();
    }
  });
});

describe("sidebar > a menu with several visible sub-items", () => {
  it("still renders as a dropdown, not a link", () => {
    renderSidebar();

    const entry = menuEntry("Users Management");

    expect(within(entry).getByRole("button")).toBeTruthy();
    // The toggle itself is a button; no top-level link replaces it.
    expect(
      within(entry).queryByRole("link", { name: "Users Management" }),
    ).toBeNull();
  });

  it("opens Fee as a dropdown now that it holds two pages", () => {
    // Fee was a single-item menu and collapsed to /fee. Referral programme
    // joined it, so the collapse must stop applying — otherwise one of the two
    // pages becomes unreachable from the sidebar.
    renderSidebar();

    const entry = menuEntry("Fee");

    expect(within(entry).getByRole("button")).toBeTruthy();
    // The toggle itself is a button; no top-level link replaces it.
    expect(
      within(entry).queryByRole("link", { name: "Users Management" }),
    ).toBeNull();
  });
});

describe("sidebar > permission filtering runs before the collapse", () => {
  it("collapses a multi-item menu down to the one page the operator may see", () => {
    // Admin Management normally has three children, but Roles and Stuck
    // Reservations both need adminUsers:manage — so adminUsers:view alone
    // leaves exactly one survivor, Users Admin.
    permissionState.can = (p) => p === "adminUsers:view";
    renderSidebar();

    const entry = menuEntry("Admin Management");
    const link = within(entry).getByRole("link");

    expect(link).toHaveAttribute("href", "/admin-users");
    expect(within(entry).queryByRole("button")).toBeNull();
  });

  it("never links to a page the operator is not permitted to open", () => {
    permissionState.can = (p) => p === "adminUsers:view";
    renderSidebar();

    // Withdraw Management's only child needs withdraw:view, which this operator
    // lacks — the menu must disappear entirely, never collapse into a link.
    expect(screen.queryByText("Withdraw Management")).toBeNull();
    expect(screen.queryByRole("link", { name: /Withdraw/ })).toBeNull();
  });
});

/**
 * #3113: MyCashBack Contested calls `@Roles('approver')` +
 * `withdraw:approve` routes. Super Admin and Admin no longer list the
 * permission but the API admits them by rank; the Accountant holds it but the
 * API refuses it on rank. The item follows the API, not the permission alone.
 */
describe("sidebar > MyCashBack Contested follows the API's approver floor", () => {
  const withoutApprove = (p: Permission) => p !== "withdraw:approve";

  it.each(["superadmin", "super_admin", "approver", "admin"])(
    "shows it to %s without withdraw:approve",
    (apiRole) => {
      permissionState.apiRole = apiRole;
      permissionState.can = withoutApprove;
      renderSidebar();
      expect(screen.queryByText("MyCashback contested")).not.toBeNull();
    },
  );

  it("hides it from the Accountant even though it holds withdraw:approve", () => {
    permissionState.apiRole = "accountant";
    permissionState.can = () => true;
    renderSidebar();
    expect(screen.queryByText("MyCashback contested")).toBeNull();
  });

  it("shows it to a custom role only with withdraw:approve", () => {
    permissionState.apiRole = "finance_ops";
    permissionState.can = withoutApprove;
    renderSidebar();
    expect(screen.queryByText("MyCashback contested")).toBeNull();
    cleanup();
    permissionState.can = () => true;
    renderSidebar();
    expect(screen.queryByText("MyCashback contested")).not.toBeNull();
  });
});
