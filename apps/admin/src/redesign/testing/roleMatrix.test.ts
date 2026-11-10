import { describe, expect, it } from "vitest";

import { isSuperadminApiRole } from "@/lib/rbac";

import {
  ROLE_MATRIX,
  ROLE_MATRIX_IDS,
  describeRoleMatrix,
  mockSessionForRole,
  runRoleMatrix,
  type RoleMatrixExpect,
  type RoleMatrixPersona,
} from "./roleMatrix";

function agreesWithScope(persona: RoleMatrixPersona): boolean {
  return persona.mayChangeGlobalSetting;
}

/** The #5273 leak: Super Admin rank, with the country scope ignored. */
function rankOnly(persona: RoleMatrixPersona): boolean {
  return isSuperadminApiRole(persona.apiRole);
}

function expects(
  subject: (persona: RoleMatrixPersona) => boolean,
): RoleMatrixExpect {
  const check = (persona: RoleMatrixPersona) => {
    expect(subject(persona)).toBe(persona.mayChangeGlobalSetting);
  };
  return {
    hqSuperAdmin: check,
    countrySuperAdmin: check,
    regionLead: check,
    countryAdmin: check,
    viewer: check,
    customRole: check,
  };
}

describe("role matrix rows", () => {
  it("names the six admins the pages already sign in as", () => {
    expect(ROLE_MATRIX.map((row) => row.id)).toEqual([...ROLE_MATRIX_IDS]);
    expect(ROLE_MATRIX.map((row) => row.label)).toEqual([
      "an HQ Super Admin",
      "a country Super Admin",
      "a region lead (API approver)",
      "a country Admin",
      "a viewer (analyst@gogocash.co)",
      "a custom role",
    ]);
  });
});

describeRoleMatrix("a global write needs Super Admin rank and head office", {
  render: () => {},
  expect: {
    hqSuperAdmin(persona) {
      expect(persona.mayChangeGlobalSetting).toBe(true);
      expect(persona.isHq).toBe(true);
      expect(mockSessionForRole(persona).data.user.apiRole).toBe("superadmin");
      expect(agreesWithScope(persona)).toBe(true);
    },
    countrySuperAdmin(persona) {
      expect(isSuperadminApiRole(persona.apiRole)).toBe(true);
      expect(persona.scope.kind).toBe("country");
      expect(persona.countrySet).toEqual(["TH"]);
      expect(persona.isHq).toBe(false);
      expect(persona.canMutateGlobal).toBe(false);
      expect(persona.canChangeGlobalSetting).toBe(false);
      expect(persona.mayChangeGlobalSetting).toBe(false);
      expect(mockSessionForRole(persona).data.user.scope.kind).toBe("country");
    },
    regionLead(persona) {
      expect(persona.apiRole).toBe("approver");
      expect(persona.role).toBe("admin");
      expect(persona.scope.kind).toBe("region");
      expect(persona.isHq).toBe(false);
      expect(persona.canMutateGlobal).toBe(true);
      expect(persona.mayChangeGlobalSetting).toBe(false);
    },
    countryAdmin(persona) {
      expect(persona.apiRole).toBe("approver");
      expect(persona.scope.kind).toBe("country");
      expect(persona.canMutateGlobal).toBe(false);
      expect(persona.mayChangeGlobalSetting).toBe(false);
    },
    viewer(persona) {
      expect(persona.role).toBe("viewer");
      expect(persona.user.email).toBe("analyst@gogocash.co");
      expect(persona.isHq).toBe(true);
      expect(persona.canChangeGlobalSetting).toBe(true);
      expect(persona.mayChangeGlobalSetting).toBe(false);
    },
    customRole(persona) {
      expect(persona.apiRole).toBe("night_shift");
      expect(persona.role).toBe("night_shift");
      expect(persona.isHq).toBe(true);
      expect(persona.can("inbox:manage")).toBe(true);
      expect(persona.can("conversion:manage")).toBe(false);
      expect(persona.mayChangeGlobalSetting).toBe(false);
    },
  },
});

describe("runRoleMatrix", () => {
  it("passes every row when the gate reads rank and scope", async () => {
    const report = await runRoleMatrix({
      render: () => {},
      expect: expects(agreesWithScope),
    });
    expect(report.failed).toEqual([]);
    expect(report.passed).toEqual([...ROLE_MATRIX_IDS]);
  });

  it("a country Super Admin treated as global fails the matrix", async () => {
    const report = await runRoleMatrix({
      render: () => {},
      expect: expects(rankOnly),
    });
    expect(report.failed.map((row) => row.id)).toEqual(["countrySuperAdmin"]);
    expect(report.failed[0]?.label).toBe("a country Super Admin");
    expect(report.passed).toEqual([
      "hqSuperAdmin",
      "regionLead",
      "countryAdmin",
      "viewer",
      "customRole",
    ]);
  });
});
