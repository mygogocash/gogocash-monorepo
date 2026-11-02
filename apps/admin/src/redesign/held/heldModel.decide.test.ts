import { describe, expect, it } from "vitest";

import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

import { heldPreview, heldRow } from "./heldFixtures";
import {
  canDecideHeld,
  chosenDecision,
  decisionButtonLabel,
  decisionDoneWords,
  decisionOptions,
  decisionRefusalWords,
  hasServerAnswer,
} from "./heldModel";

const canFor = (role: string) => (permission: Permission) =>
  (ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] ?? []).includes(
    permission,
  );

describe("heldModel decision rules (#4202 slice 2)", () => {
  it("only head office at the API's approver floor, or a custom role with conversion:manage, may decide", () => {
    expect(canDecideHeld(true, "superadmin", canFor("super_admin"))).toBe(true);
    expect(canDecideHeld(true, "super_admin", canFor("super_admin"))).toBe(
      true,
    );
    expect(canDecideHeld(true, "approver", canFor("admin"))).toBe(true);
    expect(canDecideHeld(true, "admin", canFor("admin"))).toBe(true);
    expect(canDecideHeld(true, "support", canFor("editor"))).toBe(false);
    expect(canDecideHeld(true, "editor", canFor("editor"))).toBe(false);
    expect(canDecideHeld(true, "accountant", canFor("accountant"))).toBe(false);
    expect(canDecideHeld(true, "viewer", canFor("viewer"))).toBe(false);
    expect(canDecideHeld(true, undefined, () => true)).toBe(false);
    expect(
      canDecideHeld(true, "ops_lead", (p) => p === "conversion:manage"),
    ).toBe(true);
    expect(canDecideHeld(true, "ops_lead", () => false)).toBe(false);
    expect(canDecideHeld(false, "superadmin", canFor("super_admin"))).toBe(
      false,
    );
  });

  it("draws the two cards from the preview, and Release is off with the server's reason when it cannot", () => {
    const open = decisionOptions(heldPreview(heldRow()).summary);
    expect(open).toEqual([
      {
        key: "release",
        label: "Release",
        help: "Gives back the status the partner reported: Approved. The member can withdraw it at once.",
        disabled: false,
      },
      {
        key: "keep",
        label: "Keep on hold",
        help: "Stays held and unpaid. A later reviewed release is still possible.",
        disabled: false,
      },
    ]);
    const rejected = decisionOptions(
      heldPreview(
        heldRow({
          original_conversion_status: "rejected",
          release: {
            possible: false,
            restores_to: null,
            refusal: "original_status_not_releasable",
          },
        }),
      ).summary,
    );
    expect(rejected[0]).toEqual({
      key: "release",
      label: "Release",
      help: "Cannot release. The partner rejected it.",
      disabled: true,
    });
    expect(rejected[1].disabled).toBe(false);
    const waiting = decisionOptions(
      heldPreview(
        heldRow({
          currency: "USD",
          awaiting_fx: true,
          release: {
            possible: false,
            restores_to: null,
            refusal: "fx_pending",
          },
        }),
      ).summary,
    );
    expect(waiting[0].help).toBe(
      "Cannot release. Waiting for the day's exchange rate.",
    );
    expect(waiting[0].disabled).toBe(true);
    const closed = decisionOptions(
      heldPreview(
        heldRow({
          open_hold: false,
          release: {
            possible: false,
            restores_to: null,
            refusal: "already_released",
          },
        }),
      ).summary,
    );
    expect(closed.map((option) => option.disabled)).toEqual([true, true]);
    expect(closed[1].help).toBe("It is no longer an open hold.");
  });

  it("keeps the admin's pick while the server allows it, else Keep, else Release, else nothing", () => {
    const open = decisionOptions(heldPreview(heldRow()).summary);
    expect(chosenDecision(null, open)).toBe("keep");
    expect(chosenDecision("release", open)).toBe("release");
    const rejected = decisionOptions(
      heldPreview(
        heldRow({
          release: {
            possible: false,
            restores_to: null,
            refusal: "fx_pending",
          },
        }),
      ).summary,
    );
    expect(chosenDecision("release", rejected)).toBe("keep");
    const releaseOnly = decisionOptions(
      heldPreview(heldRow({ open_hold: false })).summary,
    );
    expect(chosenDecision(null, releaseOnly)).toBe("release");
    const closed = decisionOptions(
      heldPreview(
        heldRow({
          open_hold: false,
          release: {
            possible: false,
            restores_to: null,
            refusal: "already_released",
          },
        }),
      ).summary,
    );
    expect(chosenDecision("keep", closed)).toBeNull();
  });

  it("names the decision on the button", () => {
    expect(decisionButtonLabel("release", heldPreview(heldRow()).summary)).toBe(
      "Release to Approved",
    );
    expect(
      decisionButtonLabel(
        "release",
        heldPreview(
          heldRow({
            release: { possible: true, restores_to: "pending", refusal: null },
          }),
        ).summary,
      ),
    ).toBe("Release to Pending");
    expect(decisionButtonLabel("keep", heldPreview(heldRow()).summary)).toBe(
      "Keep on hold",
    );
  });

  it("reads a 200 refusal's code as words, and shows an unknown code as the server sent it", () => {
    expect(decisionRefusalWords("fx_pending")).toBe(
      "Waiting for the day's exchange rate",
    );
    expect(decisionRefusalWords("original_status_not_releasable")).toBe(
      "The partner rejected it",
    );
    expect(decisionRefusalWords("programme_hold")).toBe(
      "The partner does not allow cashback",
    );
    expect(decisionRefusalWords("not_an_open_hold")).toBe(
      "It is no longer an open hold",
    );
    expect(decisionRefusalWords("lifecycle_quarantined")).toBe(
      "Another check held the order again, and the release is recorded as refused",
    );
    expect(decisionRefusalWords("something_new")).toBe("something_new");
    expect(decisionRefusalWords(undefined)).toBe("The server gave no reason");
  });

  it("says what went through, and who did it", () => {
    expect(
      decisionDoneWords("90401", "release", { restored_status: "approved" }),
    ).toBe(
      "You released conversion 90401. It now shows the partner's status: Approved. Saved in Platform activity.",
    );
    expect(decisionDoneWords("90401", "release", {})).toBe(
      "You released conversion 90401. Saved in Platform activity.",
    );
    expect(
      decisionDoneWords("90452", "keep", { restored_status: "approved" }),
    ).toBe("You kept conversion 90452 on hold. Saved in Platform activity.");
  });

  it("decides 'the server answered' from the status the admin client rejects with, never from a missing response key", () => {
    expect(hasServerAnswer({ status: 409, data: { message: "x" } })).toBe(true);
    expect(hasServerAnswer({ status: 500 })).toBe(true);
    expect(hasServerAnswer({ response: { status: 503 } })).toBe(true);
    expect(
      hasServerAnswer(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    ).toBe(false);
    expect(hasServerAnswer({ status: "409" })).toBe(false);
    expect(hasServerAnswer(null)).toBe(false);
    expect(hasServerAnswer("409")).toBe(false);
  });
});
