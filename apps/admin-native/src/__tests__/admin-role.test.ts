import { describe, expect, it } from "vitest";

import { canApprove, normalizeRole, roleAtLeast } from "@admin/auth/adminRole";

describe("normalizeRole", () => {
  it("maps the UI vocabulary onto the API tiers", () => {
    // Invited admins carry UI roles; legacy accounts carry API ones. Both
    // arrive through the same identity field.
    expect(normalizeRole("super_admin")).toBe("superadmin");
    expect(normalizeRole("admin")).toBe("approver");
    expect(normalizeRole("editor")).toBe("support");
    expect(normalizeRole("viewer")).toBe("viewer");
  });

  it("passes API-vocabulary roles through", () => {
    expect(normalizeRole("approver")).toBe("approver");
  });

  it("returns null for anything it does not recognise", () => {
    for (const role of ["", undefined, null, "wizard", "APPROVER"]) {
      expect(normalizeRole(role), String(role)).toBeNull();
    }
  });
});

describe("roleAtLeast", () => {
  it("FAILS CLOSED on an unrecognised role", () => {
    // New roles get added server-side. Defaulting them open is how a future
    // read-only tier silently gains a payout button.
    expect(roleAtLeast("wizard", "viewer")).toBe(false);
    expect(roleAtLeast(undefined, "viewer")).toBe(false);
  });

  it("ranks correctly in both vocabularies", () => {
    expect(roleAtLeast("superadmin", "approver")).toBe(true);
    expect(roleAtLeast("super_admin", "approver")).toBe(true);
    expect(roleAtLeast("support", "approver")).toBe(false);
    expect(roleAtLeast("editor", "approver")).toBe(false);
  });
});

describe("canApprove", () => {
  it("allows approver and above", () => {
    expect(canApprove("approver")).toBe(true);
    expect(canApprove("admin")).toBe(true);
    expect(canApprove("superadmin")).toBe(true);
  });

  it("REFUSES viewer and support", () => {
    // The server refuses them too. This stops the UI offering a payout button
    // that 403s — which reads as the app being broken and trains an operator
    // to treat refusals as noise.
    expect(canApprove("viewer")).toBe(false);
    expect(canApprove("support")).toBe(false);
    expect(canApprove("editor")).toBe(false);
  });
});
