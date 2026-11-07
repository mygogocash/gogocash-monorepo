// @vitest-environment happy-dom
/**
 * Page 82, board 2A · Page not found (#4334). It replaces the TailAdmin
 * template 404 and opens inside the admin as a page outside the menu, so the
 * frame shows the rail only, whatever address was not found.
 */
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Permission } from "@/lib/rbac";

const nav = vi.hoisted(() => ({ pathname: "", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn() }),
}));

// The mock API's viewer, analyst@gogocash.co, on the built-in Viewer matrix.
vi.mock("@/hooks/usePermissions", async () => {
  const rbac = await vi.importActual<typeof import("@/lib/rbac/permissions")>(
    "@/lib/rbac/permissions",
  );
  return {
    usePermissions: () => ({
      can: (permission: Permission) => rbac.can("viewer", permission),
      apiRole: "viewer",
      role: "viewer",
      scope: { kind: "hq" },
      countrySet: [],
    }),
  };
});
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: {
      user: {
        name: "analyst",
        email: "analyst@gogocash.co",
        role: "viewer",
      },
    },
  }),
  signOut: vi.fn(),
}));

// The frame's own neighbours, stubbed as AdminFrame.test.tsx stubs them.
vi.mock("@/lib/rbac/geoScope", () => ({
  formatAdminScopeLabel: () => "All markets",
}));
vi.mock("@/lib/api/universalSearchApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/universalSearchApi")>()),
  universalSearch: vi.fn(),
}));
vi.mock("@/components/header/NotificationDropdown", () => ({
  default: () => <button type="button">Notifications</button>,
}));
vi.mock("@/components/auth/RoutePermissionGuard", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/PageTransition", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/adminResponsive", () => ({
  publishAdminHeaderBottom: vi.fn(),
  publishAdminSidebarRight: vi.fn(),
}));

// The frame's day and night switch reads the theme; these tests do not mount a provider.
vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => ({
    theme: "light",
    hasExplicitPreference: false,
    toggleTheme: () => {},
  }),
}));

import AdminFrame from "../frame/AdminFrame";
import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import NotFoundPage from "./NotFoundPage";

/** An address no route answers, under a menu item's path. */
const DEEP_UNKNOWN = "/withdraw/no/such/page";

beforeEach(() => {
  nav.pathname = DEEP_UNKNOWN;
  nav.search = "";
});

afterEach(() => cleanup());

describe("2A · Page not found (page 82, #4334)", () => {
  it("given an address with no page > then the heading, the words and the way back", () => {
    render(<NotFoundPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The address may be wrong, or the page may have moved."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to dashboard" }),
    ).toHaveAttribute("href", "/dashboard");
  });

  it("given the page > then its tile draws the magnifier, the picture board 2A draws (#5739 I2)", () => {
    render(<NotFoundPage />);
    const heading = screen.getByRole("heading", {
      level: 1,
      name: "Page not found",
    });
    const tile = heading.parentElement?.querySelector(
      'span[aria-hidden="true"]',
    );
    const paths = tile?.querySelectorAll("svg path") ?? [];
    expect(paths).toHaveLength(1);
    expect(paths[0].getAttribute("d")).toBe(FRAME_ICON_PATHS.search);
  });

  it("given the template's words > then none of them are left", () => {
    render(<NotFoundPage />);

    expect(document.body.textContent).not.toMatch(
      /TailAdmin|ERROR|can’t seem|Back to Home Page/,
    );
  });

  it("given the analyst, a viewer > then the page loads with nothing to edit or decide", () => {
    render(<NotFoundPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeInTheDocument();
    for (const role of ["button", "textbox", "checkbox", "combobox"]) {
      expect(screen.queryAllByRole(role)).toEqual([]);
    }
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual(["/dashboard"]);
  });

  it("every control has an accessible name", () => {
    render(<NotFoundPage />);

    const controls = [
      ...screen.queryAllByRole("link"),
      ...screen.queryAllByRole("button"),
    ];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control).toHaveAccessibleName();
  });

  it("given the frame at an unknown address under a menu path > then the rail only: no section picked, no section menu, no breadcrumb", () => {
    render(
      <AdminFrame>
        <NotFoundPage />
      </AdminFrame>,
    );

    expect(
      screen.getByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { pressed: true })).toEqual([]);
    expect(screen.queryAllByRole("navigation", { name: / pages$/ })).toEqual(
      [],
    );
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
  });

  it("control: a page that claims no place at that address opens its menu section", () => {
    render(
      <AdminFrame>
        <p>Classic page</p>
      </AdminFrame>,
    );

    expect(
      screen.getByRole("navigation", { name: "Money pages" }),
    ).toBeInTheDocument();
  });
});
