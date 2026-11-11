import { describe, expect, it } from "vitest";

import { parseRoleId, rolesCorrection, rolesOpenHref } from "./rolesAddress";

const params = (query: string) => new URLSearchParams(query);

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

  it("rewrites only a bad open and leaves every other key alone", () => {
    expect(rolesCorrection(params(""))).toEqual({});
    expect(rolesCorrection(params("open=night_shift&kept=1"))).toEqual({});
    expect(rolesCorrection(params("open=Night%20shift&kept=1"))).toEqual({
      open: null,
    });
    expect(rolesCorrection(params("open=ada%40example.com&page=2"))).toEqual({
      open: null,
    });
    expect(rolesCorrection(params("kept=1"))).toEqual({});
  });
});
