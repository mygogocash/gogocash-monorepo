import {
  BUILT_IN_ADMIN_ROLE_IDS,
  BUILT_IN_ADMIN_ROLE_PERMISSIONS,
} from "@gogocash/contracts";
import { afterEach, describe, it, expect, vi } from "vitest";
import { getPermissionMeta } from "@/lib/rbac/permissionCatalog";
import {
  ALL_PERMISSIONS,
  can,
  canAny,
  canWithDynamicPermissions,
  permissionForRoute,
  ROLE_PERMISSIONS,
} from "@/lib/rbac/permissions";
import { asRole, DEFAULT_ROLE, ROLES } from "@/lib/rbac/roles";

describe("can", () => {
  it("super_admin can manage admin users", () => {
    expect(can("super_admin", "adminUsers:manage")).toBe(true);
  });

  it("admin can manage operations but NOT admin users", () => {
    expect(can("admin", "brands:manage")).toBe(true);
    expect(can("admin", "adminUsers:manage")).toBe(false);
  });

  it("editor can manage content but not money/admin", () => {
    expect(can("editor", "brands:manage")).toBe(true);
    expect(can("editor", "withdraw:manage")).toBe(false);
    expect(can("editor", "adminUsers:manage")).toBe(false);
    expect(can("editor", "inbox:manage")).toBe(true);
  });

  it("viewer can only view", () => {
    expect(can("viewer", "dashboard:view")).toBe(true);
    expect(can("viewer", "activity:view")).toBe(true);
    expect(can("viewer", "brands:manage")).toBe(false);
    expect(can("viewer", "activity:manage")).toBe(false);
    expect(can("viewer", "coupon:manage")).toBe(false);
  });

  it("no role can do nothing", () => {
    expect(can(null, "dashboard:view")).toBe(false);
    expect(can(undefined, "dashboard:view")).toBe(false);
  });
});

describe("canAny", () => {
  it("is true when the role holds at least one of the permissions", () => {
    expect(canAny("viewer", ["brands:manage", "dashboard:view"])).toBe(true);
    expect(canAny("viewer", ["brands:manage", "withdraw:manage"])).toBe(false);
  });
});

describe("canWithDynamicPermissions", () => {
  it("given a lagging API payload missing catalog > then built-in roles still allow catalog:view", () => {
    expect(
      canWithDynamicPermissions("super_admin", "catalog:view", [
        "brands:view",
        "brands:manage",
      ]),
    ).toBe(true);
  });

  it("given a custom role without catalog > then denies catalog:view", () => {
    expect(
      canWithDynamicPermissions("ops_lead", "catalog:view", ["brands:view"]),
    ).toBe(false);
  });

  it("given no dynamic payload > then uses the static matrix", () => {
    expect(canWithDynamicPermissions("viewer", "catalog:view", null)).toBe(
      true,
    );
  });

  it("maps API ranks so approver is admin, not a silent viewer", () => {
    expect(canWithDynamicPermissions("approver", "brands:manage", null)).toBe(
      true,
    );
    expect(
      canWithDynamicPermissions("approver", "adminUsers:manage", null),
    ).toBe(false);
    expect(canWithDynamicPermissions("ops_lead", "brands:manage", null)).toBe(
      false,
    );
  });

  it("maps API ranks on a lagging payload so built-in grants still apply", () => {
    expect(
      canWithDynamicPermissions("approver", "catalog:view", ["brands:view"]),
    ).toBe(true);
    expect(
      canWithDynamicPermissions("ops_lead", "catalog:view", ["brands:view"]),
    ).toBe(false);
  });
});

describe("permissionForRoute", () => {
  it("maps known routes (and nested paths) to a view permission", () => {
    expect(permissionForRoute("/admin-users")).toBe("adminUsers:view");
    expect(permissionForRoute("/withdraw/123")).toBe("withdraw:view");
    expect(permissionForRoute("/dashboard")).toBe("dashboard:view");
    expect(permissionForRoute("/activity")).toBe("activity:view");
  });

  // Founder, 10 Dec 2026: each section overview needs the permission of the
  // page whose numbers it shows, so it opens for exactly the admins who could
  // open that page.
  it("gates the Money and Inbox overviews like the pages their numbers come from", () => {
    expect(permissionForRoute("/money")).toBe("withdraw:view");
    expect(permissionForRoute("/inbox")).toBe("inbox:view");
    expect(permissionForRoute("/customer-inbox")).toBe("inbox:view");
    expect(permissionForRoute("/moneybox")).toBeNull();
  });

  it("#3132 > gates the linked search results page", () => {
    expect(permissionForRoute("/ops-search")).toBe("conversion:view");
  });

  it("returns null for unmapped routes", () => {
    expect(permissionForRoute("/totally-unknown")).toBeNull();
  });

  // #2835: the Shops page sits under Brands Management in the sidebar with
  // `brands:view`, so the page route is gated the same way.
  it("gates the Shops page like the brand pages", () => {
    expect(permissionForRoute("/shops")).toBe("brands:view");
    expect(permissionForRoute("/catalog/shops")).toBe("catalog:view");
  });

  it("gates executive, category, discover and gogopass (were open)", () => {
    expect(permissionForRoute("/category")).toBe("brands:view");
    expect(permissionForRoute("/discover")).toBe("brands:view");
    expect(permissionForRoute("/gogopass")).toBe("users:view");
  });

  /**
   * #1869: /executive still renders `mockExecutiveData.ts` — invented KPIs and a
   * fabricated P0 incident. `adminUsers:manage` is the only permission exclusive
   * to super_admin, so asserting it here is what keeps a viewer from reaching a
   * page of numbers nobody measured.
   */
  it("gates Markets pages to super_admin the same way as Social Login while the classic page draws them", () => {
    // The markets piece is off (unset fails closed): /markets is the classic
    // page, which draws its editors for anyone who opens it.
    expect(permissionForRoute("/market-availability")).toBe(
      "adminUsers:manage",
    );
    expect(permissionForRoute("/app-menu")).toBe("adminUsers:manage");
    expect(permissionForRoute("/auth-providers")).toBe("adminUsers:manage");
    expect(permissionForRoute("/markets")).toBe("adminUsers:manage");
    expect(permissionForRoute("/markets/VN")).toBe("adminUsers:manage");
    expect(permissionForRoute("/product-access")).toBe("adminUsers:manage");
    expect(permissionForRoute("/customer-inbox")).toBe("inbox:view");
    // `/markets` must not swallow the old Availability URL.
    expect(permissionForRoute("/market-availability")).toBe(
      "adminUsers:manage",
    );
    expect(can("viewer", "adminUsers:manage")).toBe(false);
  });

  it("keeps the mock-data executive page off every role but super_admin", () => {
    expect(permissionForRoute("/executive")).toBe("adminUsers:manage");
    // API `support` → editor and `approver` → admin, so these three are every
    // non-superadmin built-in the admin UI can hold.
    for (const role of ["viewer", "editor", "admin"] as const) {
      expect(can(role, "adminUsers:manage")).toBe(false);
    }
    expect(can("super_admin", "adminUsers:manage")).toBe(true);
  });

  it("gates legal routes and separates drafting from publishing", () => {
    expect(permissionForRoute("/legal")).toBe("legal:view");
    expect(permissionForRoute("/legal/terms")).toBe("legal:view");
    expect(can("viewer", "legal:view")).toBe(false);
    expect(can("editor", "legal:manage")).toBe(true);
    expect(can("admin", "legal:manage")).toBe(true);
    expect(can("editor", "legal:publish")).toBe(false);
    expect(can("admin", "legal:publish")).toBe(false);
    expect(can("super_admin", "legal:publish")).toBe(true);
  });
});

describe("permissionForRoute > Markets on the redesign kit (#4263)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(["markets", "frame,markets", "all"])(
    "with the markets piece on (%s), every built-in role opens /markets to read it",
    (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      for (const path of ["/markets", "/markets/VN"]) {
        const permission = permissionForRoute(path);
        expect(permission).not.toBeNull();
        for (const role of [
          "viewer",
          "editor",
          "accountant",
          "admin",
          "super_admin",
        ] as const) {
          expect(can(role, permission!)).toBe(true);
        }
      }
      // A custom role still needs the read, so the gate stays closed to one
      // that holds no view at all.
      expect(
        canWithDynamicPermissions(
          "ops-lead",
          permissionForRoute("/markets")!,
          [],
        ),
      ).toBe(false);
    },
  );

  it.each([undefined, "", "none", "frame", "markets,none"])(
    "with the markets piece off (%s), /markets stays Super Admin only",
    (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      expect(permissionForRoute("/markets")).toBe("adminUsers:manage");
      expect(permissionForRoute("/markets/VN")).toBe("adminUsers:manage");
      expect(can("viewer", permissionForRoute("/markets")!)).toBe(false);
    },
  );

  it("the old Markets URLs and the other Super Admin pages stay Super Admin only with the piece on", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "markets");
    for (const path of [
      "/market-availability",
      "/app-menu",
      "/product-access",
      "/auth-providers",
    ]) {
      expect(permissionForRoute(path)).toBe("adminUsers:manage");
    }
  });
});

/**
 * #5537 (founder decision, 4 Nov 2026, batch 4 item 11): the four referral
 * pages open on users:view, as /referral does. Before, only the menu hid them,
 * so a custom role without users:view opened them by URL. `/referral` never
 * covered them: a prefix matches itself and the pages under it only.
 */
describe("permissionForRoute > the four referral pages need users:view (#5537)", () => {
  const REFERRAL_PAGES = [
    "/referral-payouts",
    "/referral-programme",
    "/invite-funnel",
    "/invite-claims",
  ];

  it.each(REFERRAL_PAGES)("%s asks users:view", (path) => {
    expect(permissionForRoute(path)).toBe("users:view");
  });

  it.each(REFERRAL_PAGES)("%s still opens for every built-in role", (path) => {
    const permission = permissionForRoute(path);
    expect(permission).not.toBeNull();
    expect(ROLES.filter((role) => !can(role, permission!))).toEqual([]);
  });

  it.each(REFERRAL_PAGES)(
    "%s refuses a custom role without users:view and opens for one with it",
    (path) => {
      const permission = permissionForRoute(path);
      expect(permission).not.toBeNull();
      const everyOther = ALL_PERMISSIONS.filter((p) => p !== "users:view");
      expect(
        canWithDynamicPermissions("ops_lead", permission!, everyOther),
      ).toBe(false);
      expect(
        canWithDynamicPermissions("ops_lead", permission!, ["users:view"]),
      ).toBe(true);
    },
  );

  it("the role editor lists them under users:view", () => {
    expect(getPermissionMeta("users:view").routes).toEqual(
      expect.arrayContaining(REFERRAL_PAGES),
    );
  });
});

describe("asRole", () => {
  it("passes through valid roles and falls back otherwise", () => {
    expect(asRole("admin")).toBe("admin");
    expect(asRole("nope")).toBe(DEFAULT_ROLE);
    expect(asRole(undefined)).toBe("viewer");
  });

  it("maps API ranks onto the matching UI tier", () => {
    expect(asRole("approver")).toBe("admin");
    expect(asRole("support")).toBe("editor");
    expect(asRole("superadmin")).toBe("super_admin");
    expect(asRole("ops_lead")).toBe(DEFAULT_ROLE);
  });

  it("keeps the Accountant as its own built-in tier", () => {
    expect(asRole("accountant")).toBe("accountant");
  });
});

describe("built-in role catalog lock", () => {
  // Deliberate snapshot change (2026-09-27, in-app updates plan §5.6):
  // `notification:approve` was added to the admin and super_admin snapshots in
  // @gogocash/contracts and to both live catalogs (API BUILT_IN_ADMIN_ROLES,
  // UI ROLE_PERMISSIONS). It is the second-admin approval for promotional or
  // claim-making campaigns; editor and viewer must never hold it.
  it("grants notification:approve to admin and super_admin only", () => {
    expect(ROLE_PERMISSIONS.super_admin).toContain("notification:approve");
    expect(ROLE_PERMISSIONS.admin).toContain("notification:approve");
    expect(ROLE_PERMISSIONS.editor).not.toContain("notification:approve");
    expect(ROLE_PERMISSIONS.viewer).not.toContain("notification:approve");
    expect(BUILT_IN_ADMIN_ROLE_PERMISSIONS.editor).not.toContain(
      "notification:approve",
    );
    expect(BUILT_IN_ADMIN_ROLE_PERMISSIONS.viewer).not.toContain(
      "notification:approve",
    );
  });

  // #3113, founder decision Q1 (2026-10-03): only the built-in Accountant
  // holds withdraw:approve; it is otherwise read-only.
  it("grants withdraw:approve to the Accountant and no other built-in", () => {
    for (const role of ["super_admin", "admin", "editor", "viewer"] as const) {
      expect(can(role, "withdraw:approve")).toBe(false);
    }
    expect(can("accountant", "withdraw:approve")).toBe(true);
    expect(can("accountant", "withdraw:view")).toBe(true);
    expect(can("accountant", "quest:view")).toBe(true);
    expect(can("accountant", "users:manage")).toBe(false);
    expect(can("accountant", "adminUsers:manage")).toBe(false);
    expect(
      ROLE_PERMISSIONS.accountant.filter(
        (p) => !ROLE_PERMISSIONS.viewer.includes(p),
      ),
    ).toEqual(["withdraw:manage", "withdraw:approve"]);
    expect(BUILT_IN_ADMIN_ROLE_IDS).toContain("accountant");
  });

  it("does not grant withdraw:approve to stale built-in sessions via the static fallback", () => {
    expect(
      canWithDynamicPermissions("super_admin", "withdraw:approve", []),
    ).toBe(false);
    expect(
      canWithDynamicPermissions("accountant", "withdraw:approve", []),
    ).toBe(true);
  });

  it("matches the shared API/UI permission snapshot", () => {
    for (const id of BUILT_IN_ADMIN_ROLE_IDS) {
      expect([...ROLE_PERMISSIONS[id]].sort()).toEqual([
        ...BUILT_IN_ADMIN_ROLE_PERMISSIONS[id],
      ]);
    }
  });
});
