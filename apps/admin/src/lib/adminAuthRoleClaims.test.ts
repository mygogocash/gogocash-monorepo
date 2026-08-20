import { describe, expect, it } from "vitest";

import { resolveAdminAuthRoleClaims } from "./adminAuthRoleClaims";

describe("resolveAdminAuthRoleClaims", () => {
  it("preserves support for API-aligned actions and maps it to the editor shell", () => {
    expect(resolveAdminAuthRoleClaims("support")).toEqual({
      apiRole: "support",
      role: "editor",
    });
  });

  it("forwards login permissions when the API sent them", () => {
    expect(
      resolveAdminAuthRoleClaims("approver", ["users:view", "brands:manage"]),
    ).toEqual({
      apiRole: "approver",
      role: "admin",
      permissions: ["users:view", "brands:manage"],
    });
  });

  it("preserves a superadmin claim and maps its frontend tier", () => {
    expect(resolveAdminAuthRoleClaims("superadmin")).toEqual({
      apiRole: "superadmin",
      role: "super_admin",
    });
  });

  it("fails missing claims to the frontend default without inventing an API role", () => {
    expect(resolveAdminAuthRoleClaims(undefined)).toEqual({ role: "viewer" });
  });
});
