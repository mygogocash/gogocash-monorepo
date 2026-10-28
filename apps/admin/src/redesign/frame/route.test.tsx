// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { Suspense, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/redesign/frame/AdminFrame", () => ({
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid="redesign-frame">{children}</div>
  ),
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

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

// The layout reads `params` with use(), so it suspends on first render. A bare
// render() leaves that retry outside act and the page never leaves the fallback.
async function renderLayout() {
  await act(async () => {
    render(
      <Suspense fallback={<p>loading</p>}>
        <AdminLayout params={Promise.resolve({})}>
          <p>page body</p>
        </AdminLayout>
      </Suspense>,
    );
  });
}

describe("(admin) layout: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=frame > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    await renderLayout();
    const frame = await screen.findByTestId("redesign-frame");
    expect(within(frame).getByText("page body")).toBeInTheDocument();
    expect(screen.queryByTestId("legacy-header")).toBeNull();
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "withdraw");
    await renderLayout();
    expect(await screen.findByTestId("legacy-header")).toBeInTheDocument();
    expect(screen.getByTestId("legacy-sidebar")).toBeInTheDocument();
    expect(screen.queryByTestId("redesign-frame")).toBeNull();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });
});
