// @vitest-environment happy-dom
/**
 * Page 82 (#4334) behind the NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `errors`.
 * Unset, the classic /403 and the template 404 render as before. Set, the
 * redesigned pages render, and Page not found opens inside the admin.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { isValidElement, type ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The admin layout's parts, stubbed as frame/route.test.tsx stubs them.
vi.mock("@/redesign/frame/AdminFrame", () => ({
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid="redesign-frame">{children}</div>
  ),
}));
vi.mock("@/components/auth/AuthGuard", () => ({
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid="auth-guard">{children}</div>
  ),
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

import ForbiddenPage from "@/app/(admin)/403/page";
import Error404 from "@/app/(full-width-pages)/(error-pages)/error-404/page";
import NotFound from "@/app/not-found";

import AccessDeniedPage from "./AccessDeniedPage";
import NotFoundRoute from "./NotFoundRoute";

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

// NotFoundRoute loads the admin layout and the page on demand, so a cold
// module load is not part of what a test below waits for.
beforeAll(async () => {
  await import("@/app/(admin)/layout");
  await import("./NotFoundPage");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

/**
 * The classic 404 pages sit outside the admin frame, whose <main> every other
 * page shares, so with the piece off (every lane today) the page's own root
 * is its one main landmark (#5728 review round 2, L3).
 */
function expectOneMainHoldingThePage() {
  const [main, ...more] = screen.getAllByRole("main");
  expect(more).toEqual([]);
  expect(
    within(main).getByRole("heading", { level: 1, name: "ERROR" }),
  ).toBeInTheDocument();
  expect(
    within(main).getByRole("link", { name: "Back to Home Page" }),
  ).toBeInTheDocument();
}

const PIECE_ON = ["errors", "frame,errors", "all"];
// Unset, other pieces only, and "none", which wins over anything listed.
const PIECE_OFF = ["", "frame", "frame,rewards", "none,errors"];

describe("/403: the design-mix switch", () => {
  it.each(PIECE_ON)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j > then the redesigned 1A",
    (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = ForbiddenPage();
      expect(isValidElement(page) && page.type).toBe(AccessDeniedPage);
    },
  );

  it.each(PIECE_OFF)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j, the piece off > then the classic page, unchanged",
    (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = ForbiddenPage();
      expect(isValidElement(page) && page.type).not.toBe(AccessDeniedPage);

      render(page);
      expect(screen.getByText("403")).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { level: 1, name: "Access denied" }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "You do not have permission to view this page. If you think this is a mistake, ask a Super Admin to adjust your role.",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Back to dashboard" }),
      ).toHaveAttribute("href", "/dashboard");
    },
  );
});

describe("an unknown address (app/not-found.tsx): the design-mix switch", () => {
  it.each(PIECE_ON)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j > then 2A inside the admin",
    (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = NotFound();
      expect(isValidElement(page) && page.type).toBe(NotFoundRoute);
    },
  );

  it.each(PIECE_OFF)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j, the piece off > then the classic page, signed GoGoCash",
    (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = NotFound();
      expect(isValidElement(page) && page.type).not.toBe(NotFoundRoute);

      render(page);
      expect(
        screen.getByRole("heading", { level: 1, name: "ERROR" }),
      ).toBeInTheDocument();
      expect(
        screen.getByText("We can’t seem to find the page you are looking for!"),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Back to Home Page" }),
      ).toHaveAttribute("href", "/dashboard");
      // The template's sign-off is gone (#5705 review round 1, L7).
      expect(screen.queryByText(/TailAdmin/)).toBeNull();
      expect(screen.getByText(/© \d{4} GoGoCash$/)).toBeInTheDocument();
      expectOneMainHoldingThePage();
    },
  );
});

describe("/error-404: the design-mix switch", () => {
  it.each(PIECE_ON)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j > then 2A inside the admin",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await Error404(props);
      expect(isValidElement(page) && page.type).toBe(NotFoundRoute);
    },
  );

  it.each(PIECE_OFF)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j, the piece off > then the classic page, signed GoGoCash",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await Error404(props);
      expect(isValidElement(page) && page.type).not.toBe(NotFoundRoute);

      render(page);
      expect(
        screen.getByRole("heading", { level: 1, name: "ERROR" }),
      ).toBeInTheDocument();
      expect(
        screen.getByText("We can’t seem to find the page you are looking for!"),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Back to Home Page" }),
      ).toHaveAttribute("href", "/");
      // The template's sign-off is gone (#5705 review round 1, L7).
      expect(screen.queryByText(/TailAdmin/)).toBeNull();
      expect(screen.getByText(/© \d{4} GoGoCash$/)).toBeInTheDocument();
      expectOneMainHoldingThePage();
    },
  );
});

describe("2A opens inside the admin", () => {
  // The admin layout reads `params` with use(), so the first render suspends;
  // a bare render() leaves the retry outside act.
  async function renderRoute() {
    await act(async () => {
      render(<NotFoundRoute />);
    });
  }

  it("given the frame on > then 2A sits in the frame, behind the sign-in guard", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,errors");
    await renderRoute();

    const frame = await screen.findByTestId("redesign-frame");
    expect(
      within(screen.getByTestId("auth-guard")).getByTestId("redesign-frame"),
    ).toBe(frame);
    expect(
      await within(frame).findByRole("heading", {
        level: 1,
        name: "Page not found",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("legacy-header")).toBeNull();
  });

  it("given the frame off > then 2A sits in the classic admin, behind the sign-in guard", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "errors");
    await renderRoute();

    const guard = await screen.findByTestId("auth-guard");
    expect(within(guard).getByTestId("legacy-header")).toBeInTheDocument();
    expect(within(guard).getByTestId("legacy-sidebar")).toBeInTheDocument();
    expect(
      await within(guard).findByRole("heading", {
        level: 1,
        name: "Page not found",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("redesign-frame")).toBeNull();
  });
});
