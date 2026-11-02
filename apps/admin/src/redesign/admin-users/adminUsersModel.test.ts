import { describe, expect, it } from "vitest";

import type { DataAdminUsers, RoleDef } from "@/types/api";
import { SEA_ADMIN_REGION } from "@/lib/rbac/geoScope";

import {
  ACCOUNTANT_ROLE_ID,
  buildAdminUserRows,
  countriesSeenLabel,
  inviteRoleOptions,
  isSuperAdminRole,
  roleLabelFor,
  statusLabel,
} from "./adminUsersModel";

const ROLES: RoleDef[] = [
  {
    id: "super_admin",
    label: "Super Admin",
    description: "Full access",
    system: true,
    permissions: [],
  },
  {
    id: "editor",
    label: "Editor",
    description: "Edits catalog",
    system: true,
    permissions: [],
  },
  {
    id: ACCOUNTANT_ROLE_ID,
    label: "Accountant",
    description: "Approves withdrawals",
    system: true,
    permissions: [],
  },
];

function user(
  patch: Partial<DataAdminUsers> & Pick<DataAdminUsers, "_id">,
): DataAdminUsers {
  return {
    username: "krit.s",
    email: "krit.s@gogocash.co",
    role: "editor",
    status: "active",
    scope: { kind: "hq" },
    createdAt: new Date("2026-10-27T10:00:00.000Z"),
    updatedAt: new Date("2026-10-27T10:00:00.000Z"),
    __v: 0,
    ...patch,
  };
}

describe("adminUsersModel", () => {
  it("maps pending to Invited and active to Active", () => {
    expect(statusLabel("pending")).toBe("Invited");
    expect(statusLabel("active")).toBe("Active");
    expect(statusLabel(undefined)).toBe("Active");
  });

  it("labels countries Everywhere / region / country names", () => {
    expect(countriesSeenLabel({ kind: "hq" })).toBe("Everywhere");
    expect(
      countriesSeenLabel({ kind: "region", regionIds: ["sea"] }, [
        SEA_ADMIN_REGION,
      ]),
    ).toBe("Southeast Asia");
    expect(
      countriesSeenLabel({ kind: "country", countryCodes: ["TH", "VN"] }),
    ).toMatch(/Thailand/);
  });

  it("keeps Accountant out of selectable invite roles", () => {
    const { selectable, accountant } = inviteRoleOptions(ROLES);
    expect(selectable.map((r) => r.id)).toEqual(["super_admin", "editor"]);
    expect(accountant?.id).toBe(ACCOUNTANT_ROLE_ID);
  });

  it("recognises Super Admin role ids", () => {
    expect(isSuperAdminRole("super_admin")).toBe(true);
    expect(isSuperAdminRole("superadmin")).toBe(true);
    expect(isSuperAdminRole("admin")).toBe(false);
  });

  it("builds list rows with board words", () => {
    const rows = buildAdminUserRows(
      [
        user({ _id: "a1", status: "pending", role: "viewer" }),
        user({
          _id: "a2",
          scope: { kind: "country", countryCodes: ["TH"] },
        }),
      ],
      ROLES,
      [SEA_ADMIN_REGION],
    );
    expect(rows[0]?.status).toBe("Invited");
    expect(rows[0]?.roleLabel).toBe("Viewer");
    expect(rows[1]?.countriesLabel).toMatch(/Thailand/);
    expect(roleLabelFor("super_admin", ROLES)).toBe("Super Admin");
  });
});
