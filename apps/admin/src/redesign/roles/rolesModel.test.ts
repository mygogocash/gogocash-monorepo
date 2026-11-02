/**
 * Roles (tab 77, #4269): the page's pure rules. What a custom role may hold
 * is the contract's list (D6, #4348): what an Admin can see and change, less
 * the Super Admin routes. These tests pin that the ticks, the ready sets and
 * the saved body never reach past it.
 */
import { describe, expect, it } from "vitest";
import {
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_ROLE_DESCRIPTION_MESSAGE,
  ADMIN_V2_ROLE_LABEL_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
  BUILT_IN_ADMIN_ROLE_PERMISSIONS,
  type AdminV2Role,
} from "@gogocash/contracts";

import {
  CUSTOM_ROLE_AREAS,
  STARTING_SETS,
  actionCountLine,
  adminCountLine,
  draftChanged,
  heldLeftOutNote,
  limitToCustomRole,
  roleAreas,
  roleCreateBody,
  roleDraftProblems,
  roleUpdateBody,
  ticksChanged,
  toggleCustomRolePermission,
  withSavedRole,
} from "./rolesModel";

function inListOrder(permissions: string[]): string[] {
  return [...new Set(permissions)].sort(
    (a, b) =>
      ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.indexOf(a) -
      ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.indexOf(b),
  );
}

const ALLOWED = new Set(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS);
const NEVER = [
  "adminUsers:manage",
  "withdraw:approve",
  "payments:refund",
  "partner:credentials",
  "legal:publish",
  "notification:approve",
  "fee:manage",
  "brands:manage",
  "sponsor:manage",
];

function role(partial: Partial<AdminV2Role> = {}): AdminV2Role {
  return {
    id: "night_shift",
    label: "Night shift",
    description: "Answers members after hours.",
    system: false,
    permissions: ["users:view", "inbox:view", "inbox:manage"],
    adminCount: 0,
    ...partial,
  };
}

describe("counts", () => {
  it("names actions and admins in words, one and many", () => {
    expect(actionCountLine(1)).toBe("1 action");
    expect(actionCountLine(44)).toBe("44 actions");
    expect(adminCountLine(0)).toBe("No admins");
    expect(adminCountLine(1)).toBe("1 admin");
    expect(adminCountLine(3)).toBe("3 admins");
  });
});

describe("roleAreas: what a role can and cannot do, by area", () => {
  it("splits every catalog action of an area into can and cannot", () => {
    const areas = roleAreas(["withdraw:view", "fee:view"]);
    const money = areas.find((area) => area.title === "Money & payouts");
    expect(money?.can.map((meta) => meta.label)).toEqual(
      expect.arrayContaining(["View withdrawals", "View fees"]),
    );
    expect(money?.cannot.map((meta) => meta.id)).toEqual(
      expect.arrayContaining(["withdraw:approve", "fee:manage"]),
    );
    expect(money?.can.map((meta) => meta.id)).not.toContain("fee:manage");
  });

  it("lists an action the catalog does not know under Other, by its id", () => {
    const areas = roleAreas(["users:view", "reports:export"]);
    const other = areas.find((area) => area.title === "Other");
    expect(other?.can.map((meta) => meta.label)).toEqual(["reports:export"]);
    expect(other?.cannot).toEqual([]);
  });

  it("has no Other area when every action is known", () => {
    expect(roleAreas(["users:view"]).map((area) => area.title)).not.toContain(
      "Other",
    );
  });
});

describe("CUSTOM_ROLE_AREAS: the ticks", () => {
  it("offers exactly what a custom role may hold, each once", () => {
    const offered = CUSTOM_ROLE_AREAS.flatMap((area) =>
      area.choices.map((meta) => meta.id),
    );
    expect(new Set(offered).size).toBe(offered.length);
    expect([...offered].sort()).toEqual(
      [...ADMIN_V2_CUSTOM_ROLE_PERMISSIONS].sort(),
    );
  });

  it("never offers a Super Admin or approval action", () => {
    const offered = CUSTOM_ROLE_AREAS.flatMap((area) =>
      area.choices.map((meta) => meta.id as string),
    );
    for (const permission of NEVER) expect(offered).not.toContain(permission);
  });

  it("drops an area with nothing to offer", () => {
    for (const area of CUSTOM_ROLE_AREAS) {
      expect(area.choices.length).toBeGreaterThan(0);
    }
  });
});

describe("STARTING_SETS: the ready sets", () => {
  it("are Viewer, Content editor, Support, Finance ops and Ops admin", () => {
    expect(STARTING_SETS.map((set) => set.label)).toEqual([
      "Viewer",
      "Content editor",
      "Support",
      "Finance ops",
      "Ops admin",
    ]);
  });

  it("hold only what a custom role may hold, and name what they leave out", () => {
    for (const set of STARTING_SETS) {
      for (const permission of set.permissions) {
        expect(ALLOWED.has(permission)).toBe(true);
      }
    }
    const finance = STARTING_SETS.find((set) => set.label === "Finance ops");
    expect(finance?.permissions).toContain("withdraw:manage");
    expect(finance?.permissions).not.toContain("withdraw:approve");
    expect(finance?.leftOut).toEqual(
      expect.arrayContaining([
        "Approve withdrawals",
        "Manage fees",
        "Refund payments",
      ]),
    );
    const viewer = STARTING_SETS.find((set) => set.label === "Viewer");
    expect(viewer?.leftOut).toEqual([]);
  });
});

describe("limitToCustomRole", () => {
  it("keeps the allowed actions and names the rest", () => {
    const { kept, leftOut } = limitToCustomRole(
      BUILT_IN_ADMIN_ROLE_PERMISSIONS.super_admin,
    );
    for (const permission of kept) expect(ALLOWED.has(permission)).toBe(true);
    expect(kept.length).toBe(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.length);
    expect(leftOut).toContain("Manage admin team & roles");
    expect(leftOut).toContain("Publish legal documents");
    expect(
      limitToCustomRole(BUILT_IN_ADMIN_ROLE_PERMISSIONS.accountant),
    ).toMatchObject({ leftOut: ["Approve withdrawals"] });
  });

  it("names an unknown action by its id", () => {
    expect(limitToCustomRole(["reports:export"]).leftOut).toEqual([
      "reports:export",
    ]);
  });
});

describe("toggleCustomRolePermission", () => {
  it("ticks the view an action needs", () => {
    const next = toggleCustomRolePermission([], "withdraw:manage", true);
    expect(next).toEqual(
      expect.arrayContaining(["withdraw:manage", "withdraw:view"]),
    );
  });

  it("unticking a view unticks what needs it", () => {
    const next = toggleCustomRolePermission(
      ["withdraw:view", "withdraw:manage", "users:view"],
      "withdraw:view",
      false,
    );
    expect(next).toEqual(["users:view"]);
  });

  it("never adds an action a custom role cannot hold", () => {
    for (const permission of NEVER) {
      expect(toggleCustomRolePermission([], permission, true)).toEqual([]);
    }
  });

  it("keeps the allowed list's order, so the saved body is stable", () => {
    const next = toggleCustomRolePermission(
      ["users:view"],
      "activity:view",
      true,
    );
    const order = ADMIN_V2_CUSTOM_ROLE_PERMISSIONS;
    expect(next).toEqual(
      [...next].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    );
  });
});

describe("roleDraftProblems", () => {
  const draft = {
    label: "Night shift",
    description: "",
    permissions: ["users:view"],
  };

  it("passes a good draft", () => {
    expect(roleDraftProblems(draft)).toEqual({});
  });

  it("asks for a name of 1 to 60 characters after trimming", () => {
    expect(roleDraftProblems({ ...draft, label: "   " }).label).toBe(
      ADMIN_V2_ROLE_LABEL_MESSAGE,
    );
    expect(roleDraftProblems({ ...draft, label: "a".repeat(61) }).label).toBe(
      ADMIN_V2_ROLE_LABEL_MESSAGE,
    );
    expect(
      roleDraftProblems({ ...draft, label: ` ${"a".repeat(60)} ` }).label,
    ).toBeUndefined();
  });

  it("takes a Thai name with its combining marks", () => {
    expect(roleDraftProblems({ ...draft, label: "ทีมดูแลสมาชิก" })).toEqual({});
  });

  it("keeps what it is for to 200 characters after trimming", () => {
    expect(
      roleDraftProblems({ ...draft, description: "a".repeat(201) }).description,
    ).toBe(ADMIN_V2_ROLE_DESCRIPTION_MESSAGE);
    expect(
      roleDraftProblems({ ...draft, description: "a".repeat(200) }).description,
    ).toBeUndefined();
    expect(
      roleDraftProblems({ ...draft, description: ` ${"a".repeat(200)} ` })
        .description,
    ).toBeUndefined();
  });

  it("asks for at least one action, and only allowed ones", () => {
    expect(roleDraftProblems({ ...draft, permissions: [] }).permissions).toBe(
      ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
    );
    expect(
      roleDraftProblems({ ...draft, permissions: ["withdraw:approve"] })
        .permissions,
    ).toBe(ADMIN_V2_ROLE_PERMISSIONS_MESSAGE);
  });

  describe("on an edit", () => {
    // Saved before the allowed list shrank: it holds nothing a tick can show.
    const legacy: AdminV2Role = {
      id: "legacy_fees",
      label: "Legacy fees",
      description: "",
      system: false,
      permissions: ["fee:manage"],
      adminCount: 1,
    };

    it("leaves the actions alone when the ticks did not change, since a rename never sends them", () => {
      expect(
        roleDraftProblems(
          { label: "Legacy fee desk", description: "", permissions: [] },
          legacy,
        ),
      ).toEqual({});
    });

    it("still asks for an action once the ticks change", () => {
      const nightShift: AdminV2Role = {
        ...legacy,
        id: "night_shift",
        permissions: ["users:view"],
      };
      expect(
        roleDraftProblems(
          { label: "Night shift", description: "", permissions: [] },
          nightShift,
        ).permissions,
      ).toBe(ADMIN_V2_ROLE_PERMISSIONS_MESSAGE);
    });

    it("still checks the name", () => {
      expect(
        roleDraftProblems(
          { label: " ", description: "", permissions: [] },
          legacy,
        ).label,
      ).toBe(ADMIN_V2_ROLE_LABEL_MESSAGE);
    });
  });
});

describe("roleCreateBody", () => {
  it("trims the words and leaves an empty description out", () => {
    expect(
      roleCreateBody({
        label: "  Night shift ",
        description: "  ",
        permissions: ["users:view"],
      }),
    ).toEqual({ label: "Night shift", permissions: ["users:view"] });
    expect(
      roleCreateBody({
        label: "Night shift",
        description: " After hours. ",
        permissions: ["users:view"],
      }).description,
    ).toBe("After hours.");
  });

  it("puts the actions in the allowed list's order, each once", () => {
    const shuffled = ["inbox:manage", "users:view", "inbox:view", "users:view"];
    const expected = inListOrder(shuffled);
    expect(shuffled.slice(0, 3)).not.toEqual(expected);
    expect(
      roleCreateBody({ label: "Night", description: "", permissions: shuffled })
        .permissions,
    ).toEqual(expected);
  });
});

describe("roleUpdateBody: only what changed", () => {
  it("sends nothing when nothing changed", () => {
    const original = role();
    expect(
      roleUpdateBody(original, {
        label: original.label,
        description: original.description,
        permissions: [...original.permissions].reverse(),
      }),
    ).toEqual({});
  });

  it("sends each changed key alone", () => {
    const original = role();
    expect(
      roleUpdateBody(original, {
        label: " Late shift ",
        description: original.description,
        permissions: original.permissions,
      }),
    ).toEqual({ label: "Late shift" });
    expect(
      roleUpdateBody(original, {
        label: original.label,
        description: "",
        permissions: original.permissions,
      }),
    ).toEqual({ description: "" });
    expect(
      roleUpdateBody(original, {
        label: original.label,
        description: original.description,
        permissions: ["users:view"],
      }),
    ).toEqual({ permissions: ["users:view"] });
  });

  // A role saved before the allowed list shrank still holds `fee:manage`. The
  // editor offers only the allowed ticks, so the draft never carries it.
  const legacy = role({
    id: "legacy_ops",
    label: "Legacy ops",
    permissions: ["users:view", "fee:manage"],
    adminCount: 3,
  });

  it("a rename of a role holding an action a custom role cannot leaves its actions alone", () => {
    expect(
      roleUpdateBody(legacy, {
        label: "Legacy two",
        description: legacy.description,
        permissions: ["users:view"],
      }),
    ).toEqual({ label: "Legacy two" });
  });

  it("a swap of one tick for another, so the count stays the same, sends the new actions", () => {
    const original = role();
    expect(
      roleUpdateBody(original, {
        label: original.label,
        description: original.description,
        permissions: ["users:view", "inbox:view", "banner:view"],
      }),
    ).toEqual({
      permissions: inListOrder(["users:view", "inbox:view", "banner:view"]),
    });
  });

  it("a tick change on that role sends only allowed actions, in the list's order", () => {
    expect(
      roleUpdateBody(legacy, {
        label: legacy.label,
        description: legacy.description,
        permissions: ["inbox:view", "users:view"],
      }),
    ).toEqual({ permissions: inListOrder(["inbox:view", "users:view"]) });
  });
});

describe("ticksChanged: against the ticks the editor started with", () => {
  it("is false when the ticks are the role's allowed actions, in any order", () => {
    const legacy = role({
      permissions: ["inbox:view", "users:view", "fee:manage"],
    });
    expect(ticksChanged(legacy, ["users:view", "inbox:view"])).toBe(false);
  });

  it("is true when a tick was added or taken away", () => {
    const legacy = role({ permissions: ["users:view", "fee:manage"] });
    expect(ticksChanged(legacy, [])).toBe(true);
    expect(ticksChanged(legacy, ["users:view", "inbox:view"])).toBe(true);
  });

  it("is true when one tick was swapped for another, so the count is the same", () => {
    const original = role({ permissions: ["users:view", "inbox:view"] });
    expect(ticksChanged(original, ["users:view", "banner:view"])).toBe(true);
    // The same count with an action outside the list cut away still compares
    // the actions themselves.
    const legacy = role({ permissions: ["users:view", "fee:manage"] });
    expect(ticksChanged(legacy, ["inbox:view"])).toBe(true);
  });
});

describe("heldLeftOutNote: an edited role that holds what a custom role cannot", () => {
  it("says a change to the name or what it is for keeps them", () => {
    expect(heldLeftOutNote(["Manage fees"], 3, false)).toBe(
      "This role also holds Manage fees, which a custom role cannot hold now. Saving only the name or what it is for keeps them.",
    );
  });

  it("says a tick change takes them from the role and from every admin on it", () => {
    expect(heldLeftOutNote(["Manage fees", "Refund payments"], 3, true)).toBe(
      "Saving removes Manage fees, Refund payments from this role and from the 3 admins who have it, because a custom role cannot hold them.",
    );
    expect(heldLeftOutNote(["Manage fees"], 1, true)).toBe(
      "Saving removes Manage fees from this role and from the 1 admin who has it, because a custom role cannot hold them.",
    );
    expect(heldLeftOutNote(["Manage fees"], 0, true)).toBe(
      "Saving removes Manage fees from this role, because a custom role cannot hold them.",
    );
    expect(heldLeftOutNote(["Manage fees"], undefined, true)).toBe(
      "Saving removes Manage fees from this role and from every admin who has it, because a custom role cannot hold them.",
    );
  });
});

describe("draftChanged: whether closing the editor would lose something", () => {
  const start = {
    label: "Night shift",
    description: "After hours.",
    permissions: ["users:view", "inbox:view"],
  };

  it("is false for the words and ticks it opened with, ticks in any order", () => {
    expect(
      draftChanged(start, {
        ...start,
        permissions: ["inbox:view", "users:view"],
      }),
    ).toBe(false);
  });

  it("is true once a name, what it is for or a tick changed", () => {
    expect(draftChanged(start, { ...start, label: "Night shifts" })).toBe(true);
    expect(draftChanged(start, { ...start, description: "" })).toBe(true);
    expect(draftChanged(start, { ...start, permissions: ["users:view"] })).toBe(
      true,
    );
  });

  it("is true once one tick was swapped for another, so the count is the same", () => {
    expect(
      draftChanged(start, {
        ...start,
        permissions: ["users:view", "banner:view"],
      }),
    ).toBe(true);
  });
});

describe("withSavedRole: the list as the server's answer to a save left it", () => {
  const list = [
    role({ id: "content_lead", label: "Content lead", adminCount: 2 }),
    role(),
  ];

  it("puts an edited role in its own place, with the server's words", () => {
    const saved = role({ label: "Late shift", permissions: ["users:view"] });
    const next = withSavedRole(list, saved);
    expect(next.map((entry) => entry.id)).toEqual([
      "content_lead",
      "night_shift",
    ]);
    expect(next[1]).toEqual(saved);
    expect(next[0]).toBe(list[0]);
    // The list it was given is left as it was.
    expect(list[1].label).toBe("Night shift");
  });

  it("adds a role just made at the end", () => {
    const made = role({ id: "night_owls", label: "Night owls" });
    expect(withSavedRole(list, made).map((entry) => entry.id)).toEqual([
      "content_lead",
      "night_shift",
      "night_owls",
    ]);
  });
});
