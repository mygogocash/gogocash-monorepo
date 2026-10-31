// @vitest-environment happy-dom
/**
 * The page guard in the browser (`RoutePermissionGuard`, for custom roles the
 * edge cannot read) opens Access denied with the page it blocked, as the
 * edge guard does, so 1A can name it (#4334).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/roles", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: nav.replace }),
}));

const perms = vi.hoisted(() => ({ allowed: false }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => perms.allowed,
    ready: true,
    role: "country_lead_th",
    rolesLoaded: true,
  }),
}));

import RoutePermissionGuard from "@/components/auth/RoutePermissionGuard";

beforeEach(() => {
  nav.pathname = "/roles";
  nav.replace.mockReset();
});

afterEach(() => cleanup());

function renderGuarded() {
  return render(
    <RoutePermissionGuard>
      <p>Roles page</p>
    </RoutePermissionGuard>,
  );
}

describe("the browser guard sends the blocked page to Access denied", () => {
  it("given a custom role without the page's permission > then /403 is told /roles", () => {
    perms.allowed = false;
    renderGuarded();

    expect(nav.replace).toHaveBeenCalledTimes(1);
    const target = new URL(
      String(nav.replace.mock.calls[0][0]),
      "https://admin.gogocash.co",
    );
    expect(target.pathname).toBe("/403");
    expect([...target.searchParams.entries()]).toEqual([["from", "/roles"]]);
    expect(screen.queryByText("Roles page")).toBeNull();
  });

  it("given a blocked path with characters a query reserves > then it arrives whole", () => {
    nav.pathname = "/roles/a&b+c";
    perms.allowed = false;
    renderGuarded();

    const target = new URL(
      String(nav.replace.mock.calls[0][0]),
      "https://admin.gogocash.co",
    );
    expect([...target.searchParams.entries()]).toEqual([
      ["from", "/roles/a&b+c"],
    ]);
  });

  it("given a role that may open the page > then no redirect", () => {
    perms.allowed = true;
    renderGuarded();

    expect(nav.replace).not.toHaveBeenCalled();
    expect(screen.getByText("Roles page")).toBeInTheDocument();
  });
});
