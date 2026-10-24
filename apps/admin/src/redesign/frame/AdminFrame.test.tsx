// @vitest-environment happy-dom
/**
 * The redesigned admin frame (Page 1, #3508): which section and page it marks
 * as open, what a rail pick does, the collapse toggle, the phone drawer, and
 * that permissions decide what the menu offers.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/rbac";

const nav = { pathname: "/withdraw", search: "" };
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push }),
}));

const permissions: { can: (p: Permission) => boolean } = { can: () => true };
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (p: Permission) => permissions.can(p),
    apiRole: "admin",
    scope: { kind: "hq" },
    countrySet: [],
  }),
}));
vi.mock("@/lib/rbac/geoScope", () => ({
  formatAdminScopeLabel: () => "All markets",
}));
vi.mock("@/hooks/useGlobalAdminSearch", () => ({
  useGlobalAdminSearch: () => ({
    searchQuery: "",
    setSearchQuery: vi.fn(),
    previewOpen: false,
    setPreviewOpen: vi.fn(),
    searchLoading: false,
    previewResults: {
      users: [],
      mycashbackUsers: [],
      offers: [],
      withdraws: [],
      universal: null,
    },
    boundaryRef: { current: null },
    onSubmit: vi.fn(),
  }),
}));
vi.mock("@/components/header/NotificationDropdown", () => ({
  default: () => <button type="button">Notifications</button>,
}));
vi.mock("@/components/header/UserDropdown", () => ({
  default: () => <button type="button">Account</button>,
}));
vi.mock("@/components/auth/RoutePermissionGuard", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/PageTransition", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/adminResponsive", () => ({
  publishAdminHeaderBottom: vi.fn(),
  publishAdminSidebarRight: vi.fn(),
}));

import AdminFrame from "./AdminFrame";

function renderFrame() {
  return render(
    <AdminFrame>
      <p>Page body</p>
    </AdminFrame>,
  );
}

/** The desktop nav pane (the drawer holds a second copy when it is open). */
function pane() {
  const rail = screen.getAllByRole("button", { name: "Money" })[0];
  const node = rail.closest("div.flex.h-full");
  if (!node) throw new Error("nav pane not found");
  return within(node as HTMLElement);
}

beforeEach(() => {
  nav.pathname = "/withdraw";
  nav.search = "";
  permissions.can = () => true;
  push.mockReset();
  if (!("ResizeObserver" in globalThis)) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  }
});

// vitest globals are off, so RTL's auto-cleanup never registers.
afterEach(() => {
  cleanup();
});

describe("admin frame > the open page", () => {
  it("given /withdraw > then Money is pressed, Withdraw is current and the breadcrumb reads the trail", () => {
    renderFrame();

    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    const menu = pane().getByRole("navigation", { name: "Money pages" });
    expect(
      within(menu)
        .getByRole("link", { name: "Withdraw" })
        .getAttribute("aria-current"),
    ).toBe("page");

    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(crumbs.textContent).toBe("MoneyPayoutsWithdraw");
    expect(
      within(crumbs).getByText("Withdraw").getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByText("Page body")).toBeTruthy();
  });

  it("given a tab in the query > then the tab's own menu item is current", () => {
    nav.pathname = "/brands";
    nav.search = "tab=commission";
    renderFrame();

    const menu = pane().getByRole("navigation", {
      name: "Brands and catalog pages",
    });
    expect(
      within(menu)
        .getByRole("link", { name: "Commission" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(menu)
        .getByRole("link", { name: "Brands" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("given a page the menu does not list > then there is no breadcrumb and Overview shows", () => {
    nav.pathname = "/profile";
    renderFrame();

    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(
      pane().getByRole("navigation", { name: "Overview pages" }),
    ).toBeTruthy();
  });
});

describe("admin frame > the rail", () => {
  it("given a rail pick > then that section's menu shows and nothing navigates", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Members" }));

    expect(
      pane()
        .getByRole("button", { name: "Members" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    const menu = pane().getByRole("navigation", { name: "Members pages" });
    expect(
      within(menu).getByRole("link", { name: "GoGoCash users" }),
    ).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it("given the collapse button > then the menu hides, and a rail pick brings it back", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Collapse menu" }));
    expect(
      pane().queryByRole("navigation", { name: "Money pages" }),
    ).toBeNull();
    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("false");

    fireEvent.click(pane().getByRole("button", { name: "Growth" }));
    expect(
      pane().getByRole("navigation", { name: "Growth pages" }),
    ).toBeTruthy();
    expect(
      pane()
        .getByRole("button", { name: "Collapse menu" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("admin frame > permissions", () => {
  it("given an admin without withdraw:view > then Withdraw is not offered", () => {
    nav.pathname = "/dashboard";
    permissions.can = (p) => p !== "withdraw:view";
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Money" }));
    const menu = pane().getByRole("navigation", { name: "Money pages" });
    expect(within(menu).queryByRole("link", { name: "Withdraw" })).toBeNull();
    expect(
      within(menu).getByRole("link", { name: "Transactions" }),
    ).toBeTruthy();
  });
});

describe("admin frame > the phone drawer", () => {
  it("given Open menu > then the drawer opens, and Escape closes it", () => {
    renderFrame();

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const drawer = screen.getByRole("dialog", { name: "Admin menu" });
    expect(
      within(drawer).getByRole("navigation", { name: "Money pages" }),
    ).toBeTruthy();

    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: "Admin menu" })).toBeNull();
  });

  it("given a link in the drawer > then following it closes the drawer", () => {
    renderFrame();

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const drawer = screen.getByRole("dialog", { name: "Admin menu" });
    fireEvent.click(within(drawer).getByRole("link", { name: "Transactions" }));

    expect(screen.queryByRole("dialog", { name: "Admin menu" })).toBeNull();
  });
});
