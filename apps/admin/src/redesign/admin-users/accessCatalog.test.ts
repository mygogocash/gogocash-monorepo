import { describe, expect, it } from "vitest";

import {
  ACCESS_ACTIONS,
  ACCESS_SECTIONS,
  accessSummary,
  canGiveAction,
  canGivePosition,
  positionStarts,
} from "./accessCatalog";

describe("accessCatalog", () => {
  it("ACCESS_ACTIONS > lists every admin action once, in menu order", () => {
    expect(ACCESS_ACTIONS).toHaveLength(113);
    expect(new Set(ACCESS_ACTIONS.map((a) => a.id)).size).toBe(113);
    expect(ACCESS_SECTIONS[0]).toBe("Inbox");
    expect(ACCESS_SECTIONS.at(-1)).toBe("Settings");
  });

  it("positionStarts > given a Super Admin > then every action is ticked", () => {
    expect(
      ACCESS_ACTIONS.every((a) => positionStarts("super_admin", a.id)),
    ).toBe(true);
  });

  it("positionStarts > given a Viewer > then nothing is ticked", () => {
    expect(ACCESS_ACTIONS.some((a) => positionStarts("viewer", a.id))).toBe(
      false,
    );
  });

  it("positionStarts > given the owner's picks on 16 Nov > then Admin pays no crypto payout and edits quests", () => {
    expect(positionStarts("admin", "wd-paid")).toBe(false);
    expect(positionStarts("admin", "wd-decide")).toBe(true);
    expect(positionStarts("admin", "quest-edit")).toBe(true);
    expect(positionStarts("editor", "quest-edit")).toBe(false);
  });

  it("positionStarts > given an Accountant > then only today's money approvals are ticked", () => {
    const ticked = ACCESS_ACTIONS.filter((a) =>
      positionStarts("accountant", a.id),
    ).map((a) => a.id);
    expect(ticked).toEqual([
      "wd-decide",
      "wd-paid",
      "wd-details",
      "mc-decide",
      "mc-claim",
    ]);
  });

  it("positionStarts > given a custom role > then nothing is ticked here (its ticks live on the Roles page)", () => {
    expect(ACCESS_ACTIONS.some((a) => positionStarts("ops_lead", a.id))).toBe(
      false,
    );
  });

  it("canGivePosition > given a Super Admin > then every position, custom roles included", () => {
    for (const id of [
      "super_admin",
      "admin",
      "accountant",
      "editor",
      "viewer",
      "ops_lead",
    ]) {
      expect(canGivePosition("superadmin", id)).toBe(true);
    }
  });

  it("canGivePosition > given an Admin > then Editor and Viewer only", () => {
    expect(canGivePosition("approver", "editor")).toBe(true);
    expect(canGivePosition("approver", "viewer")).toBe(true);
    for (const id of ["super_admin", "admin", "accountant", "ops_lead"]) {
      expect(canGivePosition("approver", id)).toBe(false);
    }
  });

  it("canGivePosition > given an Editor or Viewer > then nothing", () => {
    expect(canGivePosition("support", "viewer")).toBe(false);
    expect(canGivePosition("viewer", "viewer")).toBe(false);
  });

  it("canGiveAction > given an Admin > then only actions an Admin starts with", () => {
    expect(canGiveAction("approver", "inbox-reply")).toBe(true);
    expect(canGiveAction("approver", "fee-edit")).toBe(false);
    expect(canGiveAction("superadmin", "fee-edit")).toBe(true);
  });

  it("accessSummary > names each position's starting access", () => {
    expect(accessSummary("super_admin")).toBe("Everything");
    expect(accessSummary("viewer")).toBe("Read only");
    expect(accessSummary("editor")).toBe("Editor defaults");
    expect(accessSummary("accountant")).toBe("Accountant defaults");
    expect(accessSummary("ops_lead")).toBe("Custom role");
  });
});
