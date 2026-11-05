// @vitest-environment happy-dom
/**
 * #5537 (founder decision, 4 Nov 2026, batch 4 item 11): the four referral
 * pages need users:view. The edge proxy cannot read a custom role, so this
 * browser guard is what sends one without users:view to Access denied. The
 * guard, `usePermissions` and the route table are the real ones; only the
 * session, the role list and the router stand in.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ALL_PERMISSIONS, ROLES, type Permission } from "@/lib/rbac";
import type { RoleDef } from "@/types/api";

const nav = vi.hoisted(() => ({ pathname: "/", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: nav.replace }),
}));

const session = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: session.user },
  }),
}));

// The role list (`GET /admin/roles`), as it answers once loaded.
const catalog = vi.hoisted(() => ({ roles: [] as RoleDef[] }));
vi.mock("@/hooks/useRoles", () => ({
  useRolesQuery: () => ({
    data: { data: catalog.roles },
    isSuccess: true,
    isError: false,
  }),
}));

import RoutePermissionGuard from "./RoutePermissionGuard";

const REFERRAL_PAGES = [
  "/referral-payouts",
  "/referral-programme",
  "/invite-funnel",
  "/invite-claims",
];

/** A custom role (no built-in tier) that holds exactly these permissions. */
function signInCustomRole(permissions: readonly Permission[]) {
  session.user = { email: "ops@gogocash.co", role: "ops_lead" };
  catalog.roles = [
    {
      id: "ops_lead",
      label: "Ops lead",
      system: false,
      permissions: [...permissions],
    },
  ];
}

/** Opens the page the way a typed or pasted address does. */
function openByUrl(path: string) {
  nav.pathname = path;
  return render(
    <RoutePermissionGuard>
      <p>Referral page</p>
    </RoutePermissionGuard>,
  );
}

beforeEach(() => {
  nav.replace.mockReset();
  catalog.roles = [];
});

afterEach(() => cleanup());

describe("RoutePermissionGuard > the four referral pages need users:view (#5537)", () => {
  it.each(REFERRAL_PAGES)(
    "given a custom role with every permission but users:view opens %s by URL > then Access denied, told the page",
    (path) => {
      signInCustomRole(ALL_PERMISSIONS.filter((p) => p !== "users:view"));
      openByUrl(path);

      expect(nav.replace).toHaveBeenCalledTimes(1);
      const target = new URL(
        String(nav.replace.mock.calls[0][0]),
        "https://admin.gogocash.co",
      );
      expect(target.pathname).toBe("/403");
      expect([...target.searchParams.entries()]).toEqual([["from", path]]);
      expect(screen.queryByText("Referral page")).toBeNull();
    },
  );

  it.each(REFERRAL_PAGES)(
    "given a custom role with users:view alone opens %s > then the page opens",
    (path) => {
      signInCustomRole(["users:view"]);
      openByUrl(path);

      expect(nav.replace).not.toHaveBeenCalled();
      expect(screen.getByText("Referral page")).toBeInTheDocument();
    },
  );

  it("given each built-in role > then every referral page opens, as before", () => {
    for (const role of ROLES) {
      session.user = { email: `${role}@gogocash.co`, role };
      for (const path of REFERRAL_PAGES) {
        openByUrl(path);
        expect(screen.getByText("Referral page")).toBeInTheDocument();
        cleanup();
      }
    }
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
