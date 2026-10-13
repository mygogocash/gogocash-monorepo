import { describe, expect, it } from "vitest";

import { sanitisedErrorBody } from "../../src/admin/envelope.ts";
import { NestHttpException } from "../../src/admin/nest-exception.ts";
import {
  ADMIN_FORBIDDEN,
  BUILT_IN_ADMIN_ROLES,
  isBuiltInAdminRole,
  permissionsForAdminRole,
  permissionsForRole,
  roleHasAccess,
  rolesGuard,
  toUiRoleId,
  type AdminRoleDef,
  type CustomAdminRoleLookup,
  type RolesGuardRoute,
  type RolesGuardUser,
} from "../../src/admin/roles.ts";
import { importNest, nestSource, nestStringLiterals } from "./nest-source.ts";

// Cases follow apps/api/src/admin/roles.guard.spec.ts (minus @MoneyApproval)
// and apps/api/src/admin/roles/admin-role.service.spec.ts.

const API_ROLES = ["viewer", "support", "approver", "superadmin"] as const;
const UI_ROLES = ["super_admin", "admin", "editor", "accountant"] as const;
const ODD_ROLES = [undefined, null, "", "custom-ops", "Viewer", "SUPERADMIN", " viewer", "toString", "constructor", "__proto__", "hasOwnProperty"];

type CustomRow = { roleId: string; system: boolean; permissions?: unknown[] | null };

function lookupFrom(rows: CustomRow[]) {
  const calls: string[] = [];
  const lookup: CustomAdminRoleLookup = async (roleId) => {
    calls.push(roleId);
    return rows.find((row) => row.roleId === roleId && row.system === false) ?? null;
  };
  return { lookup, calls };
}

const NO_ROWS = lookupFrom([]).lookup;

async function decide(user: RolesGuardUser | undefined, route: RolesGuardRoute, lookup: CustomAdminRoleLookup = NO_ROWS) {
  try {
    await rolesGuard(user, route, lookup);
    return "allow";
  } catch (error) {
    if (!(error instanceof NestHttpException)) throw error;
    expect(sanitisedErrorBody(error, "/admin/flash-sales")).toEqual({ statusCode: 403, message: ADMIN_FORBIDDEN, path: "/admin/flash-sales" });
    return "deny";
  }
}

/** The two rank tables, read from user-admin.schema.ts. */
function nestRankTables() {
  const source = nestSource("admin/user-admin/schemas/user-admin.schema.ts");
  const table = (name: string) => {
    const block = new RegExp(`const ${name}: Record<[^>]+> = \\{([\\s\\S]*?)\\};`).exec(source)![1];
    return Object.fromEntries([...block.matchAll(/^\s*(\w+): '?(\w+)'?,$/gm)].map((match) => [match[1], match[2]]));
  };
  const rank = Object.fromEntries(Object.entries(table("ROLE_RANK")).map(([role, value]) => [role, Number(value)]));
  return { rank, uiToApi: table("UI_ROLE_TO_API") };
}

describe("roleHasAccess (user-admin.schema.ts)", () => {
  it("given the schema's own tables > then every role meets exactly the floors its rank allows", () => {
    const { rank, uiToApi } = nestRankTables();
    expect(rank).toEqual({ viewer: 0, support: 1, approver: 2, superadmin: 3 });
    expect(Object.keys(uiToApi)).toEqual(["super_admin", "admin", "editor", "viewer", "accountant"]);
    const oracle = (actual: unknown, required: string) => {
      const mapped = actual == null ? "viewer" : typeof actual === "string" && Object.hasOwn(uiToApi, actual) ? uiToApi[actual] : actual;
      const actualRank = typeof mapped === "string" && Object.hasOwn(rank, mapped) ? rank[mapped] : -1;
      return actualRank >= rank[required];
    };
    for (const actual of [...API_ROLES, ...UI_ROLES, ...ODD_ROLES, 3, true]) {
      for (const required of API_ROLES) {
        expect(roleHasAccess(actual, required), `${String(actual)} >= ${required}`).toBe(oracle(actual, required));
      }
    }
  });

  it("given the mapped names > then UI roles rank as their API tier, a missing role as viewer, a custom or empty one as -1", () => {
    expect(roleHasAccess("super_admin", "superadmin")).toBe(true);
    expect(roleHasAccess("admin", "approver")).toBe(true);
    expect(roleHasAccess("admin", "superadmin")).toBe(false);
    expect(roleHasAccess("editor", "support")).toBe(true);
    expect(roleHasAccess("accountant", "viewer")).toBe(true);
    expect(roleHasAccess("accountant", "support")).toBe(false);
    expect(roleHasAccess(undefined, "viewer")).toBe(true);
    expect(roleHasAccess(null, "viewer")).toBe(true);
    expect(roleHasAccess("", "viewer")).toBe(false);
    expect(roleHasAccess("custom-ops", "viewer")).toBe(false);
  });
});

describe("built-in role catalog (roles/built-in-admin-roles.ts)", () => {
  type NestCatalog = {
    BUILT_IN_ADMIN_ROLES: readonly AdminRoleDef[];
    toUiRoleId(role: unknown): unknown;
    isBuiltInAdminRole(role: unknown): boolean;
    permissionsForAdminRole(role: unknown): string[];
  };

  it("given the API's catalog file > then the kernel's catalog is equal to it", async () => {
    const nest = await importNest<NestCatalog>("admin/roles/built-in-admin-roles.ts");
    expect(BUILT_IN_ADMIN_ROLES).toEqual(nest.BUILT_IN_ADMIN_ROLES);
    expect(BUILT_IN_ADMIN_ROLES.map((role) => role.id)).toEqual(["super_admin", "admin", "accountant", "editor", "viewer"]);
  });

  it("given any role > then the API's lookups and the kernel's agree", async () => {
    const nest = await importNest<NestCatalog>("admin/roles/built-in-admin-roles.ts");
    for (const role of [...API_ROLES, ...UI_ROLES, ...ODD_ROLES, 3]) {
      expect(toUiRoleId(role), String(role)).toBe(nest.toUiRoleId(role));
      expect(isBuiltInAdminRole(role), String(role)).toBe(nest.isBuiltInAdminRole(role));
      expect(permissionsForAdminRole(role), String(role)).toEqual(nest.permissionsForAdminRole(role));
    }
  });

  it("given the W1 permissions > then the built-ins hold what the plan says", () => {
    expect(permissionsForAdminRole("editor")).toEqual(expect.arrayContaining(["banner:view", "banner:manage", "brands:manage"]));
    expect(permissionsForAdminRole("viewer")).toContain("banner:view");
    expect(permissionsForAdminRole("viewer")).not.toContain("banner:manage");
    expect(permissionsForAdminRole("custom-ops")).toEqual([]);
  });
});

describe("permissionsForRole (AdminRoleService)", () => {
  it("given a custom role row > then its permissions; none > then the built-in catalog", async () => {
    const { lookup, calls } = lookupFrom([
      { roleId: "custom-ops", system: false, permissions: ["banner:manage"] },
      { roleId: "custom-empty", system: false, permissions: null },
      { roleId: "viewer", system: true, permissions: ["everything"] },
    ]);
    expect(await permissionsForRole("custom-ops", lookup)).toEqual(["banner:manage"]);
    expect(await permissionsForRole("custom-empty", lookup)).toEqual([]);
    expect(await permissionsForRole("ghost", lookup)).toEqual([]);
    // The lookup is by UI id, and system rows never count.
    expect(await permissionsForRole("viewer", lookup)).toEqual(permissionsForAdminRole("viewer"));
    expect(await permissionsForRole("superadmin", lookup)).toEqual(permissionsForAdminRole("super_admin"));
    expect(calls).toEqual(["custom-ops", "custom-empty", "ghost", "viewer", "super_admin"]);
  });

  it("given a role naming an Object.prototype member > then the id is cast as mongoose casts it", async () => {
    const { lookup, calls } = lookupFrom([]);
    await permissionsForRole("toString", lookup);
    expect(calls).toEqual([String(Object.prototype.toString)]);
    await expect(permissionsForRole("__proto__", lookup)).rejects.toThrow(/Cast to string failed/);
  });

  it("given a padded role id > then the lookup gets it trimmed, as admin_roles' trimmed roleId casts the filter", async () => {
    const { lookup, calls } = lookupFrom([{ roleId: "custom-ops", system: false, permissions: ["banner:manage"] }]);
    expect(await permissionsForRole("  custom-ops  ", lookup)).toEqual(["banner:manage"]);
    expect(calls).toEqual(["custom-ops"]);
    expect(nestSource("admin/roles/admin-role.schema.ts")).toMatch(/@Prop\(\{ required: true, unique: true, trim: true \}\)\s+roleId: string;/);
  });

  it("given a stored role that is an object or an array > then the API's cast refuses it before any lookup, so it never matches a custom role", async () => {
    const { lookup, calls } = lookupFrom([{ roleId: "ops_custom", system: false, permissions: ["banner:manage"] }]);
    for (const role of [{ _id: "ops_custom", $ne: null }, { $ne: null }, ["ops_custom"], {}]) {
      await expect(permissionsForRole(role, lookup), JSON.stringify(role)).rejects.toThrow(/Cast to string failed/);
    }
    expect(calls).toEqual([]);
  });

  it("given a lookup that returns a built-in row > then it throws, rather than handing a built-in catalog to a custom id", async () => {
    const builtInRow: CustomAdminRoleLookup = async () => ({ system: true, permissions: ["everything"] });
    await expect(permissionsForRole("custom-ops", builtInRow)).rejects.toThrow(/system: false/);
  });
});

describe("rolesGuard (RolesGuard)", () => {
  const viewerRoute: RolesGuardRoute = { roles: ["viewer"], adminRoleService: false };
  const superadminRoute: RolesGuardRoute = { roles: ["superadmin"], adminRoleService: false };
  const bannerManage = (adminRoleService: boolean): RolesGuardRoute => ({ roles: ["support"], permissions: ["banner:manage"], adminRoleService });

  it("given a route without @Roles > then everyone passes", async () => {
    expect(await decide({ role: "custom-ops" }, { roles: [], adminRoleService: false })).toBe("allow");
    expect(await decide(undefined, { roles: [], adminRoleService: true })).toBe("allow");
  });

  it("given a role meeting the floor > then pass; under it > then 403 with the API's copy", async () => {
    expect(await decide({ role: "superadmin" }, superadminRoute)).toBe("allow");
    expect(await decide({ role: "super_admin" }, superadminRoute)).toBe("allow");
    expect(await decide({ role: "approver" }, superadminRoute)).toBe("deny");
    expect(await decide({ role: "support" }, { roles: ["approver", "support"], adminRoleService: false })).toBe("allow");
  });

  it("given no role > then it is a viewer: reads pass, writes do not", async () => {
    expect(await decide({}, viewerRoute)).toBe("allow");
    expect(await decide({ role: null }, viewerRoute)).toBe("allow");
    expect(await decide({}, bannerManage(true))).toBe("deny");
  });

  it("given a custom role on a route without @RequirePermission > then 403, even with every permission attached", async () => {
    expect(await decide({ role: "custom-ops", permissions: ["banner:view"] }, viewerRoute)).toBe("deny");
    expect(await decide({ role: "custom-ops" }, { roles: ["viewer"], permissions: [], adminRoleService: true })).toBe("deny");
  });

  it("given a built-in role under the floor > then the catalog cannot lift it", async () => {
    // admin holds fee:manage and editor holds brands:manage, yet both stay below the floor.
    expect(await decide({ role: "admin" }, { roles: ["superadmin"], permissions: ["fee:manage"], adminRoleService: true })).toBe("deny");
    expect(await decide({ role: "editor" }, { roles: ["approver"], permissions: ["brands:manage"], adminRoleService: true })).toBe("deny");
    expect(await decide({ role: "accountant", permissions: ["banner:manage"] }, bannerManage(true))).toBe("deny");
  });

  it("given a token permissions claim > then it alone decides for a custom role, replacing the lookup", async () => {
    const { lookup, calls } = lookupFrom([{ roleId: "custom-ops", system: false, permissions: ["banner:manage"] }]);
    expect(await decide({ role: "custom-ops", permissions: ["banner:manage", 7] }, bannerManage(true), lookup)).toBe("allow");
    expect(await decide({ role: "custom-ops", permissions: ["banner:view"] }, bannerManage(true), lookup)).toBe("deny");
    // The claim widens past the stored role too: it is authoritative, not a filter.
    expect(await decide({ role: "custom-none", permissions: ["banner:manage"] }, bannerManage(false))).toBe("allow");
    expect(calls).toEqual([]);
  });

  it("given an empty or string-free permissions claim > then it is ignored and the role is looked up", async () => {
    const { lookup, calls } = lookupFrom([{ roleId: "custom-ops", system: false, permissions: ["banner:manage"] }]);
    expect(await decide({ role: "custom-ops", permissions: [] }, bannerManage(true), lookup)).toBe("allow");
    expect(await decide({ role: "custom-ops", permissions: [1, null] }, bannerManage(true), lookup)).toBe("allow");
    expect(await decide({ role: "custom-ops", permissions: "banner:manage" }, bannerManage(true), lookup)).toBe("allow");
    expect(calls).toEqual(["custom-ops", "custom-ops", "custom-ops"]);
  });

  it("given AdminRoleService injected > then a custom role's stored permissions decide", async () => {
    const { lookup } = lookupFrom([
      { roleId: "custom-ops", system: false, permissions: ["banner:manage", "banner:view"] },
      { roleId: "custom-read", system: false, permissions: ["banner:view"] },
    ]);
    expect(await decide({ role: "custom-ops" }, bannerManage(true), lookup)).toBe("allow");
    expect(await decide({ role: "custom-read" }, bannerManage(true), lookup)).toBe("deny");
    expect(await decide({ role: "custom-read" }, { roles: ["viewer"], permissions: ["banner:view"], adminRoleService: true }, lookup)).toBe("allow");
    expect(await decide({ role: "ghost" }, bannerManage(true), lookup)).toBe("deny");
    expect(await decide({ role: "custom-ops" }, { roles: ["support"], permissions: ["banner:manage", "brands:manage"], adminRoleService: true }, lookup)).toBe(
      "deny",
    );
  });

  it("given no AdminRoleService > then the built-in catalog alone: a custom role is always refused", async () => {
    const { lookup, calls } = lookupFrom([{ roleId: "custom-ops", system: false, permissions: ["banner:manage"] }]);
    expect(await decide({ role: "custom-ops" }, bannerManage(false), lookup)).toBe("deny");
    expect(calls).toEqual([]);
  });

  it("given the custom role read fails > then the guard rejects with that error, which the filter makes a 500", async () => {
    const failing: CustomAdminRoleLookup = async () => {
      throw new Error("admin_roles unavailable");
    };
    await expect(rolesGuard({ role: "custom-ops" }, bannerManage(true), failing)).rejects.toThrow("admin_roles unavailable");
  });

  it("given the guard's source > then the 403 copy is the API's", () => {
    expect(nestStringLiterals("admin/roles.guard.ts")).toContain(ADMIN_FORBIDDEN);
  });
});
