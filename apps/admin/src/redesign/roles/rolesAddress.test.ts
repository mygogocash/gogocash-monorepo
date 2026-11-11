import { describe, expect, it } from "vitest";

import { parseRoleId, rolesOpenHref } from "./rolesAddress";

describe("the open role in the address", () => {
  it("keeps a role id and drops a label, an email, a blank and an over-long word", () => {
    expect(parseRoleId("night_shift")).toBe("night_shift");
    expect(parseRoleId("super_admin")).toBe("super_admin");
    expect(parseRoleId("content-lead")).toBe("content-lead");
    expect(rolesOpenHref(parseRoleId("night_shift"))).toBe(
      "/roles?open=night_shift",
    );

    for (const bad of [
      null,
      "",
      " ",
      "Night shift",
      "ada@example.com",
      "not an id",
      "a".repeat(65),
    ]) {
      expect(parseRoleId(bad)).toBeNull();
      expect(rolesOpenHref(bad)).toBe("/roles");
    }
  });
});
