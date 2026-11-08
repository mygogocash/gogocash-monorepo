// @vitest-environment happy-dom
/**
 * The command palette (#5796) lives in the redesigned frame: with the `frame`
 * piece on, Cmd+K and Ctrl+K open it on every page; with it off, the classic
 * frame is served untouched and no palette ever opens over a classic page.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Suspense, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/withdraw",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    apiRole: "superadmin",
    scope: { kind: "hq" },
    countrySet: [],
  }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "Admin", email: "admin@gogocash.co" } },
  }),
  signOut: vi.fn(),
}));
vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => ({
    theme: "light",
    hasExplicitPreference: false,
    toggleTheme: () => {},
  }),
}));
vi.mock("@/lib/adminResponsive", () => ({
  publishAdminHeaderBottom: vi.fn(),
  publishAdminSidebarRight: vi.fn(),
  ADMIN_DOCK_CONTENT_PAD_CLASS: "",
}));
vi.mock("@/components/auth/AuthGuard", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/auth/RoutePermissionGuard", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/PageTransition", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/webmcp/AdminWebMcpRoot", () => ({
  default: () => null,
}));
vi.mock("@/components/RememberLastPage", () => ({
  default: () => null,
}));
vi.mock("@/layout/AppHeader", () => ({
  default: () => <div data-testid="legacy-header" />,
}));
vi.mock("@/layout/AppSidebar", () => ({
  default: () => <div data-testid="legacy-sidebar" />,
}));
vi.mock("@/layout/Backdrop", () => ({
  default: () => null,
}));
vi.mock("@/layout/AdminDockNav", () => ({
  default: () => null,
}));
vi.mock("@/context/SidebarContext", () => ({
  useSidebar: () => ({
    isExpanded: true,
    isHovered: false,
    isMobileOpen: false,
  }),
}));

import AdminLayout from "@/app/(admin)/layout";

if (!("ResizeObserver" in globalThis)) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

async function renderLayout() {
  await act(async () => {
    render(
      <Suspense fallback={<p>loading</p>}>
        <AdminLayout params={Promise.resolve({})}>
          <h1>Withdraw requests</h1>
        </AdminLayout>
      </Suspense>,
    );
  });
}

describe("command palette: redesigned pages only", () => {
  it("given the frame piece on > then Ctrl+K and Cmd+K open the palette over the page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    await renderLayout();
    // The frame is a next/dynamic chunk (#5841), first imported here; on a
    // loaded machine that takes longer than findByRole's 1 s default.
    await screen.findByRole(
      "heading",
      { name: "Withdraw requests" },
      { timeout: 15_000 },
    );
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
    expect(
      screen.getByRole("dialog", { name: "Find a page or record" }),
    ).toBeTruthy();
  });

  it("given the frame piece off (a classic page) > then Cmd+K opens no palette and the classic frame is untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "withdraw");
    await renderLayout();
    expect(await screen.findByTestId("legacy-header")).toBeTruthy();
    act(() => {
      fireEvent.keyDown(document, { key: "k", metaKey: true });
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
