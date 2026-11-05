// @vitest-environment happy-dom
/**
 * #5537: the sidebar's "Others" group shows a line only to an admin its gate
 * admits, exactly as the main menu does. `routePermissions.guard.test.ts`
 * checks that each Others line asks its route's view permission; these tests
 * check that the sidebar honours that permission when it draws the group.
 *
 * The group is empty today, so each test adds probe lines for its own run and
 * removes them after. Each probe asks the permission its route asks.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALL_PERMISSIONS,
  permissionForRoute,
  type Permission,
} from "@/lib/rbac";

const permissionState: {
  can: (p: Permission) => boolean;
  apiRole?: string;
} = { can: (_p: Permission) => true };

// `can` keeps one identity across renders, as the real hook's `useCallback`
// does. A new function each render changes the sidebar's memoised menu every
// render, and with an active page the submenu effect then never settles.
vi.mock("@/hooks/usePermissions", () => {
  const can = (p: Permission) => permissionState.can(p);
  return {
    usePermissions: () => ({
      apiRole: permissionState.apiRole,
      can,
      canAny: () => true,
      ready: true,
      role: "admin",
      rolesLoaded: true,
    }),
  };
});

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

import AppSidebarContent, {
  othersItems,
  type NavItem,
} from "./AppSidebarContent";

/** The route guard's permission for a probe path; the probes ask the same. */
function routePermission(path: string): Permission {
  const permission = permissionForRoute(path);
  if (!permission) throw new Error(`${path} has no route permission`);
  return permission;
}

/** A top-level Others link. Its route asks users:view. */
const PROBE_LINK: NavItem = {
  name: "Probe referral payouts",
  icon: null,
  path: "/referral-payouts",
  permission: routePermission("/referral-payouts"),
};

/** An Others dropdown with two pages. Their routes ask conversion:view. */
const PROBE_MENU: NavItem = {
  name: "Probe conversions",
  icon: null,
  subItems: [
    {
      name: "Probe held conversions",
      path: "/conversion/held",
      permission: routePermission("/conversion/held"),
    },
    {
      name: "Probe untagged conversions",
      path: "/conversion/untagged",
      permission: routePermission("/conversion/untagged"),
    },
  ],
};

/**
 * An Others dropdown kept for the API's top role. Its routes ask
 * conversion:view. Both pages carry the same gate, so the dropdown shows or
 * goes as a whole and never collapses into a single link.
 */
const PROBE_SUPERADMIN_MENU: NavItem = {
  name: "Probe Super Admin pages",
  icon: null,
  subItems: [
    {
      name: "Probe conversion refresh",
      path: "/conversion/refresh",
      permission: routePermission("/conversion/refresh"),
      requireSuperadmin: true,
    },
    {
      name: "Probe rejection notes",
      path: "/conversion/rejection-notes",
      permission: routePermission("/conversion/rejection-notes"),
      requireSuperadmin: true,
    },
  ],
};

/**
 * An Others dropdown behind the API's approver floor: a built-in role passes
 * on rank, a custom role needs the permission. Its routes ask users:view.
 */
const PROBE_FLOOR_MENU: NavItem = {
  name: "Probe approver pages",
  icon: null,
  subItems: [
    {
      name: "Probe invite funnel",
      path: "/invite-funnel",
      permission: routePermission("/invite-funnel"),
      apiRoleFloor: "approver",
    },
    {
      name: "Probe invite claims",
      path: "/invite-claims",
      permission: routePermission("/invite-claims"),
      apiRoleFloor: "approver",
    },
  ],
};

/** The probes, in the order the group draws them. */
const PROBES: readonly NavItem[] = [
  PROBE_LINK,
  PROBE_MENU,
  PROBE_SUPERADMIN_MENU,
  PROBE_FLOOR_MENU,
];

/** Whatever the group holds outside these tests, put back after each one. */
const REAL_OTHERS_ITEMS: readonly NavItem[] = [...othersItems];

const CUSTOM_ROLE = "ops_lead";

function renderSidebar(activePath?: string) {
  return render(
    <AppSidebarContent isSubItemActive={(path) => path === activePath} />,
  );
}

/** A custom role that holds exactly these permissions. */
function holds(...grants: Permission[]) {
  signedInAs(CUSTOM_ROLE, ...grants);
}

/** An admin on this API role that holds exactly these permissions. */
function signedInAs(apiRole: string, ...grants: Permission[]) {
  permissionState.apiRole = apiRole;
  permissionState.can = (p) => grants.includes(p);
}

/** The Others dropdown with this name, or null when the group does not draw it. */
function othersMenu(name: string): HTMLElement | null {
  return screen.queryByRole("button", { name });
}

beforeEach(() => {
  permissionState.can = () => true;
  permissionState.apiRole = undefined;
  othersItems.splice(0, Infinity, ...PROBES);
});

// vitest's globals are off here, so testing-library's auto-cleanup never
// registers; without this each render stacks another sidebar.
afterEach(() => {
  cleanup();
  othersItems.splice(0, Infinity, ...REAL_OTHERS_ITEMS);
});

describe("sidebar > the Others group asks each line's permission", () => {
  it("draws every Others line for an admin who holds their permissions", () => {
    holds("users:view", "conversion:view");
    renderSidebar();

    expect(screen.getByText("Others")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Probe referral payouts" }),
    ).toHaveAttribute("href", "/referral-payouts");
    expect(
      screen.getByRole("button", { name: "Probe conversions" }),
    ).toBeTruthy();
  });

  it("hides an Others link from a custom role without its route's permission", () => {
    holds("conversion:view");
    renderSidebar();

    expect(screen.queryByText("Probe referral payouts")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Probe conversions" }),
    ).toBeTruthy();
  });

  it("hides an Others sub-item from a custom role without its route's permission", () => {
    holds("users:view");
    renderSidebar();

    expect(screen.queryByText("Probe conversions")).toBeNull();
    expect(screen.queryByText("Probe held conversions")).toBeNull();
    expect(screen.queryByText("Probe untagged conversions")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Probe referral payouts" }),
    ).toBeTruthy();
  });

  it("drops the Others heading when the role may open none of its lines", () => {
    holds("dashboard:view");
    renderSidebar();

    expect(screen.queryByText("Others")).toBeNull();
    expect(screen.queryByText("Probe referral payouts")).toBeNull();
    expect(screen.queryByText("Probe conversions")).toBeNull();
  });

  it("opens the dropdown that holds the current page, counting only the lines it draws", () => {
    // The link above it is hidden, so the dropdown is the group's first line.
    holds("conversion:view");
    renderSidebar("/conversion/untagged");

    const entry = screen
      .getByRole("button", { name: "Probe conversions" })
      .closest("li") as HTMLElement;
    expect(within(entry).getByRole("button")).toHaveClass("menu-item-active");
  });
});

describe("sidebar > the Others group asks each line's role gate", () => {
  it("hides a Super Admin only Others line from a custom role that holds every permission", () => {
    holds(...ALL_PERMISSIONS);
    renderSidebar();

    expect(othersMenu("Probe Super Admin pages")).toBeNull();
    expect(screen.queryByText("Probe conversion refresh")).toBeNull();
    expect(othersMenu("Probe conversions")).not.toBeNull();
  });

  it("draws a Super Admin only Others line for a Super Admin", () => {
    signedInAs("superadmin", ...ALL_PERMISSIONS);
    renderSidebar();

    expect(othersMenu("Probe Super Admin pages")).not.toBeNull();
  });

  it("hides an approver-floor Others line from a custom role without its permission", () => {
    holds("conversion:view");
    renderSidebar();

    expect(othersMenu("Probe approver pages")).toBeNull();
    expect(screen.queryByText("Probe invite funnel")).toBeNull();
    expect(othersMenu("Probe conversions")).not.toBeNull();
  });

  it("draws an approver-floor Others line for a custom role that holds its permission", () => {
    holds("users:view");
    renderSidebar();

    expect(othersMenu("Probe approver pages")).not.toBeNull();
  });

  it("draws an approver-floor Others line for a built-in approver on rank alone", () => {
    signedInAs("approver");
    renderSidebar();

    expect(othersMenu("Probe approver pages")).not.toBeNull();
    expect(othersMenu("Probe Super Admin pages")).toBeNull();
  });
});
