import { describe, expect, it } from "vitest";

import type { DataAdminUsers, RoleDef } from "@/types/api";
import { SEA_ADMIN_REGION, type AdminGeoScope } from "@/lib/rbac/geoScope";

import {
  ACCOUNTANT_ROLE_ID,
  adminRowActions,
  buildAdminUserRows,
  countriesSeenLabel,
  hiddenControlsNote,
  inviteRoleOptions,
  isSuperAdminRole,
  ownCountriesAsk,
  refusalStatus,
  roleChangeWords,
  roleLabelFor,
  statusLabel,
  undoRoleFor,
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

  it("offers at invite only the built-in roles this admin may give (#5159 L2)", () => {
    const catalog: RoleDef[] = [
      ...ROLES,
      {
        id: "admin",
        label: "Admin",
        description: "Ops",
        system: true,
        permissions: [],
      },
      {
        id: "viewer",
        label: "Viewer",
        description: "Read",
        system: true,
        permissions: [],
      },
      {
        id: "night_shift",
        label: "Night shift",
        description: "Custom",
        system: false,
        permissions: [],
      },
    ];
    const ids = (apiRole: unknown) =>
      inviteRoleOptions(catalog, apiRole).map((role) => role.id);
    expect(ids("superadmin")).toEqual([
      "super_admin",
      "editor",
      ACCOUNTANT_ROLE_ID,
      "admin",
      "viewer",
    ]);
    expect(ids("super_admin")).toContain(ACCOUNTANT_ROLE_ID);
    expect(ids("approver")).toEqual(["editor", "admin", "viewer"]);
    expect(ids("admin")).toEqual(["editor", "admin", "viewer"]);
    expect(ids("support")).toEqual(["editor", "viewer"]);
    expect(ids("viewer")).toEqual(["viewer"]);
    // The Accountant, a custom role and a missing role give nothing (#3113).
    expect(ids(ACCOUNTANT_ROLE_ID)).toEqual([]);
    expect(ids("night_shift")).toEqual([]);
    expect(ids(undefined)).toEqual([]);
    expect(ids("")).toEqual([]);
  });

  it("gives row actions only where the API's manage rule takes them (#5159 L3)", () => {
    const hq = { kind: "hq" as const };
    const th = { kind: "country" as const, countryCodes: ["TH"] };
    const region = { kind: "region" as const, regionIds: ["sea"] };
    const head = {
      canManage: true,
      scope: hq,
      countrySet: "all" as const,
      ownId: "me",
    };
    const regionLead = { ...head, scope: region, countrySet: ["TH", "VN"] };
    const countryTeam = { ...head, scope: th, countrySet: ["TH"] };
    const row = (id: string, scope: DataAdminUsers["scope"]) =>
      user({ _id: id, scope });
    const ALL = {
      changeRole: true,
      changeCountries: true,
      resetPassword: true,
      remove: true,
    };
    const NONE = {
      changeRole: false,
      changeCountries: false,
      resetPassword: false,
      remove: false,
    };
    expect(adminRowActions(head, row("a", hq))).toEqual(ALL);
    expect(adminRowActions(head, row("me", hq))).toEqual(ALL);
    expect(
      adminRowActions({ ...head, canManage: false }, row("a", th)),
    ).toEqual(NONE);
    expect(adminRowActions(regionLead, row("a", th))).toEqual(ALL);
    expect(
      adminRowActions(
        regionLead,
        row("a", { kind: "country", countryCodes: ["TH", "PH"] }),
      ),
    ).toEqual(NONE);
    expect(
      adminRowActions(
        regionLead,
        row("a", { kind: "country", countryCodes: [] }),
      ),
    ).toEqual(NONE);
    expect(adminRowActions(regionLead, row("a", hq))).toEqual(NONE);
    expect(adminRowActions(regionLead, row("a", undefined))).toEqual(NONE);
    expect(adminRowActions(regionLead, row("a", region))).toEqual(NONE);
    expect(adminRowActions(countryTeam, row("a", th))).toEqual({
      ...ALL,
      changeCountries: false,
    });
    // Outside head office no one changes their own scope.
    expect(adminRowActions(regionLead, row("me", th))).toEqual({
      ...ALL,
      changeCountries: false,
    });
  });

  it("says what a role change does, for every kind of change (#5705)", () => {
    const words = (fromRoleId: string, toRoleId: string, ownRow = false) =>
      roleChangeWords({
        fromRoleId,
        fromLabel: roleLabelFor(fromRoleId, ROLES),
        toRoleId,
        toLabel: roleLabelFor(toRoleId, ROLES),
        ownRow,
        everywhere: false,
        countriesLabel: "Thailand",
      });
    expect(words("editor", "viewer")).toEqual({
      change: "From Editor to Viewer.",
      consequence: "They lose access from their next request.",
    });
    expect(words("viewer", "admin")).toEqual({
      change: "From Viewer to Admin.",
      consequence: "They get more access from their next request.",
    });
    expect(words("admin", "editor").consequence).toBe(
      "They lose access from their next request.",
    );
    // Accountant and custom roles sit beside the ladder, not on it.
    expect(words("editor", "night_shift").consequence).toBe(
      "Their access changes from their next request.",
    );
    expect(words(ACCOUNTANT_ROLE_ID, "viewer").consequence).toBe(
      "Their access changes from their next request.",
    );
    expect(words("editor", ACCOUNTANT_ROLE_ID)).toEqual({
      change: "From Editor to Accountant.",
      consequence:
        "Their access changes from their next request. Accountants approve withdrawals and money grants. Everywhere else they can only view.",
    });
    expect(words("editor", "super_admin").consequence).toBe(
      "Their countries stay Thailand, so from their next request they manage only the admins inside those countries.",
    );
    expect(words("super_admin", "viewer").consequence).toBe(
      "They stop managing admins and roles from their next request.",
    );
    expect(words("super_admin", ACCOUNTANT_ROLE_ID).consequence).toMatch(
      /stop managing admins and roles.*Accountants approve withdrawals/,
    );
    expect(words("super_admin", "viewer", true).consequence).toBe(
      "This is your own account. The new role applies from your next request, and you cannot give yourself back a role you lose.",
    );
  });

  it("Undo sends back the role as stored, and never one the server must refuse (#5705)", () => {
    expect(undoRoleFor("editor", false)).toBe("editor");
    // The API's own name goes back, not the UI tier the row shows.
    expect(undoRoleFor("approver", false)).toBe("approver");
    expect(undoRoleFor("night_shift", false)).toBe("night_shift");
    // A missing role ranks as viewer at the API.
    expect(undoRoleFor(undefined, false)).toBe("viewer");
    // The API refuses a blank role (400).
    expect(undoRoleFor("", false)).toBeNull();
    expect(undoRoleFor("  ", false)).toBeNull();
    // Any change on your own row takes Super Admin away, and PATCH
    // /admin/:id is Super Admin only, so your own Undo is always refused.
    expect(undoRoleFor("super_admin", true)).toBeNull();
  });

  it("words the Super Admin promotion by the admin's countries, which a role change keeps (#5159 review L5)", () => {
    const promote = (everywhere: boolean, countriesLabel: string) =>
      roleChangeWords({
        fromRoleId: "editor",
        fromLabel: "Editor",
        toRoleId: "super_admin",
        toLabel: "Super Admin",
        ownRow: false,
        everywhere,
        countriesLabel,
      }).consequence;
    expect(promote(true, "Everywhere")).toBe(
      "Their countries stay Everywhere, so from their next request they manage every admin and role.",
    );
    expect(promote(false, "Thailand, Vietnam")).toBe(
      "Their countries stay Thailand, Vietnam, so from their next request they manage only the admins inside those countries.",
    );
    expect(ownCountriesAsk("Thailand")).toEqual({
      title: "Change your own countries to Thailand?",
      consequence:
        "This is your own account. From your next request you see only Thailand, and only another head-office Super Admin can give you every country back.",
      confirmLabel: "Change my countries",
    });
  });

  it("says in one sentence why controls are missing (#5159 review L4)", () => {
    const viewer = (
      canManage: boolean,
      scope: AdminGeoScope,
      countrySet: "all" | string[],
    ) => ({ canManage, scope, countrySet, ownId: "me" });
    const hq = { kind: "hq" as const };
    expect(hiddenControlsNote(viewer(true, hq, "all"), true)).toBeNull();
    expect(hiddenControlsNote(viewer(false, hq, "all"), true)).toBe(
      "Only a Super Admin can change an admin's role or countries, reset a password or remove an admin.",
    );
    expect(hiddenControlsNote(viewer(false, hq, "all"), false)).toBe(
      "Only a Super Admin can change the admin team, and only an Admin or above outside a country team can invite.",
    );
    expect(
      hiddenControlsNote(
        viewer(true, { kind: "country", countryCodes: ["TH"] }, ["TH"]),
        false,
      ),
    ).toBe(
      "A country team cannot invite admins or change their countries, and can manage only admins whose countries are all inside its own.",
    );
    expect(
      hiddenControlsNote(
        viewer(true, { kind: "region", regionIds: ["sea"] }, ["TH", "VN"]),
        true,
      ),
    ).toBe(
      "You can manage only admins whose countries are all inside yours, so the others show their role without controls.",
    );
  });

  it("reads only a 4xx as the server's refusal", () => {
    const err = (status: unknown) => Object.assign(new Error("x"), { status });
    expect(refusalStatus(err(400))).toBe(400);
    expect(refusalStatus(err(403))).toBe(403);
    expect(refusalStatus(err(409))).toBe(409);
    expect(refusalStatus(err(499))).toBe(499);
    expect(refusalStatus(err(500))).toBeNull();
    expect(refusalStatus(err(503))).toBeNull();
    expect(refusalStatus(err(0))).toBeNull();
    expect(refusalStatus(err(undefined))).toBeNull();
    expect(refusalStatus(new Error("no status"))).toBeNull();
    expect(refusalStatus(null)).toBeNull();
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
