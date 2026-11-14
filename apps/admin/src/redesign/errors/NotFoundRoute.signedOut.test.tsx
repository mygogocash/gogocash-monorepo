// @vitest-environment happy-dom
/**
 * 2A opens inside the admin, so it sits behind the admin's sign-in guard
 * (#4334). Most unknown addresses never reach it signed out (the proxy sends
 * them to sign in first), but a public one does (`/error-404`, `/signin/x`):
 * with `errors` on, such a visitor is sent to sign in and shown nothing of
 * the admin. The real AuthGuard runs here; route.test.tsx stubs it.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/error-404",
  useRouter: () => ({ replace: nav.replace }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: "unauthenticated", data: null }),
}));

// The admin layout's other parts, stubbed as frame/route.test.tsx stubs them.
vi.mock("@/redesign/frame/AdminFrame", () => ({
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid="redesign-frame">{children}</div>
  ),
}));
vi.mock("@/components/webmcp/AdminWebMcpRoot", () => ({
  default: () => null,
}));
vi.mock("@/components/RememberLastPage", () => ({
  default: () => null,
}));

import NotFoundRoute from "./NotFoundRoute";

// NotFoundRoute loads the admin layout and the page on demand, so a cold
// module load is not part of what a test below waits for.
beforeAll(async () => {
  await import("@/app/(admin)/layout");
  await import("./NotFoundPage");
});

afterEach(() => {
  cleanup();
  nav.replace.mockReset();
  vi.unstubAllEnvs();
});

describe("2A for a signed-out visitor", () => {
  it("given a public unknown address and no session > then sign in first, with the address kept, and nothing of the admin shown", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,errors");
    await act(async () => {
      render(<NotFoundRoute />);
    });

    // The guard sits in the layout that loads on demand, so it runs a moment
    // after the render; the checks below only mean something once it has.
    await waitFor(() =>
      expect(nav.replace).toHaveBeenCalledWith(
        "/signin?callbackUrl=%2Ferror-404",
      ),
    );
    expect(screen.getByText("Redirecting to sign in…")).toBeInTheDocument();
    expect(screen.queryByTestId("redesign-frame")).toBeNull();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});
