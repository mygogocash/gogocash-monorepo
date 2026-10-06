import { describe, it, expect } from "vitest";
import {
  fromApiRole,
  DEFAULT_ROLE,
  isSuperadminApiRole,
  meetsApiRoleFloor,
} from "@/lib/rbac/roles";

/**
 * The NestJS API and this admin UI use different role vocabularies:
 *   API:      viewer | support | approver | superadmin
 *   Frontend: super_admin | admin | editor | viewer
 * `fromApiRole` translates an API role (as returned by POST /admin/login) into
 * the frontend Role the UI gates on. Without it, the API's "superadmin" is not
 * a frontend Role and silently degrades to viewer (empty menu, /403).
 */
describe("fromApiRole", () => {
  it("maps the API 'superadmin' to the frontend 'super_admin'", () => {
    expect(fromApiRole("superadmin")).toBe("super_admin");
  });

  it("passes through the shared 'viewer' role unchanged", () => {
    expect(fromApiRole("viewer")).toBe("viewer");
  });

  it("maps API operational ranks onto the matching UI tiers", () => {
    expect(fromApiRole("support")).toBe("editor");
    expect(fromApiRole("approver")).toBe("admin");
  });

  it("falls back to the default role for missing/empty values", () => {
    expect(fromApiRole(undefined)).toBe(DEFAULT_ROLE);
    expect(fromApiRole(null)).toBe(DEFAULT_ROLE);
    expect(fromApiRole("")).toBe(DEFAULT_ROLE);
  });

  it("preserves an unknown non-empty id (forward-compat with custom roles)", () => {
    // A future API-issued custom role id should reach the dynamic role store
    // rather than being dropped here.
    expect(fromApiRole("ops_lead")).toBe("ops_lead");
  });
});

// Routes that are `@Roles('superadmin')` on the API gate on this, whatever the
// permission matrix grants (#2850 follow-up: brand info, main link, loose-link
// media).
describe("isSuperadminApiRole", () => {
  it("given the API's superadmin or its UI twin super_admin > then it is true", () => {
    expect(isSuperadminApiRole("superadmin")).toBe(true);
    expect(isSuperadminApiRole("super_admin")).toBe(true);
  });

  it("given any lower, custom or missing role > then it is false", () => {
    for (const role of [
      "approver",
      "admin",
      "support",
      "viewer",
      "",
      null,
      undefined,
    ]) {
      expect(isSuperadminApiRole(role)).toBe(false);
    }
  });
});

// Controls whose API route has an explicit `@Roles(floor)` gate on this, so an
// admin never sees a button whose save the API refuses (#2890 role check).
describe("meetsApiRoleFloor", () => {
  it("given a built-in role in either vocabulary > then it compares by rank", () => {
    expect(meetsApiRoleFloor("superadmin", "superadmin")).toBe(true);
    expect(meetsApiRoleFloor("super_admin", "superadmin")).toBe(true);
    expect(meetsApiRoleFloor("approver", "approver")).toBe(true);
    expect(meetsApiRoleFloor("admin", "approver")).toBe(true);
    expect(meetsApiRoleFloor("approver", "superadmin")).toBe(false);
    expect(meetsApiRoleFloor("admin", "superadmin")).toBe(false);
    expect(meetsApiRoleFloor("support", "approver")).toBe(false);
    expect(meetsApiRoleFloor("editor", "approver")).toBe(false);
    expect(meetsApiRoleFloor("editor", "support")).toBe(true);
    expect(meetsApiRoleFloor("viewer", "support")).toBe(false);
    expect(meetsApiRoleFloor("viewer", "viewer")).toBe(true);
  });

  it("given a missing role > then it fails closed as viewer", () => {
    for (const role of [undefined, null, "", 42]) {
      expect(meetsApiRoleFloor(role, "support")).toBe(false);
      expect(meetsApiRoleFloor(role, "viewer")).toBe(true);
    }
  });

  it("given a built-in role > then the permission callback is never consulted", () => {
    expect(meetsApiRoleFloor("viewer", "approver", () => true)).toBe(false);
  });

  // #3113: the Accountant ranks as viewer on every API floor; its approvals go
  // through the API's money-approval routes, not rank.
  it("given the Accountant > then it ranks as viewer and never consults the permission", () => {
    expect(meetsApiRoleFloor("accountant", "viewer")).toBe(true);
    expect(meetsApiRoleFloor("accountant", "support")).toBe(false);
    expect(meetsApiRoleFloor("accountant", "approver", () => true)).toBe(false);
  });

  it("given a custom role > then it passes only on the route's declared permissions", () => {
    expect(meetsApiRoleFloor("ops_lead", "approver")).toBe(false);
    expect(meetsApiRoleFloor("ops_lead", "approver", () => false)).toBe(false);
    expect(meetsApiRoleFloor("ops_lead", "approver", () => true)).toBe(true);
  });
});
