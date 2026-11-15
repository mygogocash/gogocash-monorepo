import { describe, expect, it } from "vitest";

import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

import {
  HELD_KEEP_EFFECT,
  HELD_KEEP_NOTE_EFFECT,
} from "@/lib/mockHeldConversions";

import { heldPreview, heldRow } from "./heldFixtures";
import {
  canDecideHeld,
  chosenDecision,
  decisionButtonLabel,
  decisionDoneWords,
  decisionOptions,
  decisionOutcome,
  decisionRefusalWords,
  hasServerAnswer,
  nothingToDecideWords,
  REASON_CLEARED,
  releaseLine,
  sameKeepNote,
  unknownSettledBy,
  waitsForClickProofReread,
} from "./heldModel";

/** A preview summary whose Keep the server refuses for `refusal` (#5218). */
function keepRefused(
  refusal: "already_kept" | "not_an_open_hold",
  release: Parameters<typeof heldRow>[0] = {},
) {
  const summary = heldPreview(heldRow(release)).summary;
  return {
    ...summary,
    keep: { possible: false, effect: HELD_KEEP_EFFECT, refusal },
  };
}

const CURRENT_NOTE = "Asked the partner for the order export";

/** A kept, open row: the server offers Keep only as a note change (#5218 round 3, option B). */
function noteOnly(
  release: Parameters<typeof heldRow>[0] = {},
  currentNote: string | null = CURRENT_NOTE,
) {
  const summary = heldPreview(heldRow(release)).summary;
  return {
    ...summary,
    keep: {
      possible: true,
      effect: HELD_KEEP_NOTE_EFFECT,
      refusal: null,
      note_only: true,
      current_note: currentNote,
    },
  };
}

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
        noteOnly: false,
      },
      {
        key: "keep",
        label: "Keep on hold",
        help: "Stays held and unpaid. A later reviewed release is still possible.",
        disabled: false,
        noteOnly: false,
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
      noteOnly: false,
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

  it("a preview that could not read the click proof turns Release off in the founder's words and keeps Keep on, chosen (#5185, founder decision 7 Nov 2026)", () => {
    const unread = heldPreview(
      heldRow({
        user_id: "6650a1b2c3d4e5f6a74f2a91",
        click_proof: null,
        release: {
          possible: false,
          restores_to: null,
          refusal: "click_proof_unread",
        },
      }),
    ).summary;
    const options = decisionOptions(unread);
    expect(options[0]).toEqual({
      key: "release",
      label: "Release",
      help: "Cannot release. Click proof could not be read. Try again before releasing.",
      disabled: true,
      noteOnly: false,
    });
    expect(options[1]).toMatchObject({ key: "keep", disabled: false });
    expect(chosenDecision(null, options)).toBe("keep");
    expect(chosenDecision("release", options)).toBeNull();
    expect(waitsForClickProofReread(unread)).toBe(true);
    expect(releaseLine(unread)).toEqual({
      text: "Cannot release",
      sub: "Click proof could not be read. Try again before releasing",
    });
    expect(decisionRefusalWords("click_proof_unread")).toBe(
      "Click proof could not be read. Try again before releasing",
    );
    // Only that refusal asks for a re-read: another refusal, or none, never.
    expect(waitsForClickProofReread(heldPreview(heldRow()).summary)).toBe(
      false,
    );
    expect(
      waitsForClickProofReread(
        heldPreview(
          heldRow({
            release: {
              possible: false,
              restores_to: null,
              refusal: "fx_pending",
            },
          }),
        ).summary,
      ),
    ).toBe(false);
  });

  it("keeps the admin's pick while the server allows it; with no pick, Keep while it is open; never Release by itself (#5218 r2, M1)", () => {
    const open = decisionOptions(heldPreview(heldRow()).summary);
    expect(chosenDecision(null, open)).toBe("keep");
    expect(chosenDecision("release", open)).toBe("release");
    expect(chosenDecision("keep", open)).toBe("keep");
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
    // A pick the server has since turned off is dropped, not swapped.
    expect(chosenDecision("release", rejected)).toBeNull();
    expect(chosenDecision(null, rejected)).toBe("keep");
    const releaseOnly = decisionOptions(
      heldPreview(heldRow({ open_hold: false })).summary,
    );
    // Release pays: it is only ever the admin's own pick.
    expect(chosenDecision(null, releaseOnly)).toBeNull();
    expect(chosenDecision("keep", releaseOnly)).toBeNull();
    expect(chosenDecision("release", releaseOnly)).toBe("release");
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

  it("an API from before option B that turns Keep off on a kept row: Keep is off and says so, and nothing is chosen until the admin picks Release (#5218 r2, M1)", () => {
    const kept = decisionOptions(keepRefused("already_kept"));
    expect(kept[1]).toEqual({
      key: "keep",
      label: "Keep on hold",
      help: "It is already kept on hold.",
      disabled: true,
      noteOnly: false,
    });
    expect(kept[0].disabled).toBe(false);
    expect(chosenDecision(null, kept)).toBeNull();
    // A Keep the server refused as already kept never turns into a Release.
    expect(chosenDecision("keep", kept)).toBeNull();
    expect(chosenDecision("release", kept)).toBe("release");
    const closed = decisionOptions(keepRefused("not_an_open_hold"));
    expect(closed[1].help).toBe("It is no longer an open hold.");
    // An API before #5218 sends no refusal: the old words stay.
    const older = decisionOptions({
      ...heldPreview(heldRow()).summary,
      keep: { possible: false, effect: HELD_KEEP_EFFECT },
    });
    expect(older[1].help).toBe("It is no longer an open hold.");
  });

  it("nothing to decide says why: a kept row with Release off is not called a closed hold (#5218)", () => {
    const noRelease = {
      release: {
        possible: false,
        restores_to: null,
        refusal: "fx_pending" as const,
      },
    };
    expect(nothingToDecideWords(keepRefused("already_kept", noRelease))).toBe(
      "Nothing to decide: it is already kept on hold, and Release is off.",
    );
    expect(
      nothingToDecideWords(keepRefused("not_an_open_hold", noRelease)),
    ).toBe("Nothing to decide: this conversion is no longer an open hold.");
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
    // #6358 Part 2 A1b review (Low 2): a lost race (the update guard's, or
    // #5185's) answers lifecycle_rejected and records nothing, while a real
    // lifecycle refusal records one. The words are true for both.
    expect(decisionRefusalWords("lifecycle_rejected")).toBe(
      "The release did not go through. If Release is still offered, you can try again",
    );
    expect(decisionRefusalWords("something_new")).toBe("something_new");
    expect(decisionRefusalWords(undefined)).toBe("The server gave no reason");
  });

  it("a refusal the server saves in Platform activity never says Nothing was written (#5218)", () => {
    expect(decisionRefusalWords("lifecycle_unavailable")).toBe(
      "The server could not run the release. The conversion did not change, and the refusal is saved in Platform activity",
    );
    expect(decisionRefusalWords("reviewer_required")).toBe(
      "Your admin account has no name for Platform activity. The conversion did not change, and the refusal is saved in Platform activity",
    );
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

  it.each([
    [
      "a 409 in the API's shape",
      true,
      { status: 409, data: { statusCode: 409, message: "x" } },
    ],
    [
      "a 409 with a bare message",
      true,
      { status: 409, data: { message: "x" } },
    ],
    ["a 403 with no body", true, { status: 403, data: "" }],
    ["a raw AxiosError 400", true, { response: { status: 400, data: {} } }],
    [
      "a 500 in the API's shape",
      false,
      {
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      },
    ],
    ["an empty 500 from /api/backend", false, { status: 500, data: "" }],
    [
      "a 502 page from the edge",
      false,
      { status: 502, data: "<html>502 Bad Gateway</html>" },
    ],
    [
      "a 504 page from the edge",
      false,
      { status: 504, data: "<html>504 Gateway Time-out</html>" },
    ],
    ["a raw AxiosError 503 with no body", false, { response: { status: 503 } }],
    [
      "the proxy's own 503",
      false,
      {
        status: 503,
        data: {
          message: "This service is temporarily unavailable.",
          code: "x",
        },
      },
    ],
    [
      "a network failure",
      false,
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
    ],
    ["a status sent as text", false, { status: "409" }],
    ["nothing", false, null],
    ["a bare string", false, "409"],
  ] as const)(
    "hasServerAnswer: given %s > then answered is %s (#5218)",
    (_label, answered, error) => {
      expect(hasServerAnswer(error)).toBe(answered);
    },
  );

  it.each([
    ["a completed decision", "done", { operation_status: "completed" }],
    [
      "a refused decision",
      "refused",
      { operation_status: "refused", reason: "fx_pending" },
    ],
    [
      "a 200 with no decision status",
      "unknown",
      { kept: true, conversion_id: "90452" },
    ],
    ["an empty 200 body", "unknown", ""],
    [
      "a status the page does not know",
      "unknown",
      { operation_status: "running" },
    ],
    ["a status in another case", "unknown", { operation_status: "Completed" }],
    ["a null body", "unknown", null],
    ["a bare string", "unknown", "completed"],
  ] as const)(
    "decisionOutcome: given %s > then %s (#5218)",
    (_label, outcome, result) => {
      expect(decisionOutcome(result)).toBe(outcome);
    },
  );
  describe("a second Keep changes only the note (#5218 round 3, founder option B)", () => {
    it("on a kept row the Keep card is Update note, on, and it shows the current note", () => {
      const options = decisionOptions(noteOnly());
      expect(options[1]).toEqual({
        key: "keep",
        label: "Update note",
        help: `${HELD_KEEP_NOTE_EFFECT} Current note: ${CURRENT_NOTE}.`,
        disabled: false,
        noteOnly: true,
      });
      expect(options[0]).toMatchObject({ key: "release", noteOnly: false });
      expect(decisionButtonLabel("keep", noteOnly())).toBe("Update note");
      const none = decisionOptions(noteOnly({}, null));
      expect(none[1].help).toBe(
        `${HELD_KEEP_NOTE_EFFECT} Current note: none on file.`,
      );
    });

    it("nothing is chosen on a kept row until the admin picks a card", () => {
      const options = decisionOptions(noteOnly());
      expect(chosenDecision(null, options)).toBeNull();
      expect(chosenDecision("keep", options)).toBe("keep");
      expect(chosenDecision("release", options)).toBe("release");
    });

    it("a note that matches the current one after trimming is not a change", () => {
      expect(sameKeepNote(noteOnly(), `  ${CURRENT_NOTE} `)).toBe(true);
      expect(sameKeepNote(noteOnly(), "Partner called back today")).toBe(false);
      // Only on a kept row: a first Keep has no note to match.
      expect(sameKeepNote(heldPreview(heldRow()).summary, CURRENT_NOTE)).toBe(
        false,
      );
      expect(sameKeepNote(noteOnly({}, null), "Anything at all here")).toBe(
        false,
      );
    });

    it("the outcome says the note was updated, never that the purchase was kept again", () => {
      const words = decisionDoneWords("90455", "keep", {
        kept: true,
        note_updated: true,
      });
      expect(words).toBe(
        "You updated the note on conversion 90455. It stays on hold, and nothing else changed. Saved in Platform activity.",
      );
      expect(words).not.toMatch(/kept conversion/);
      expect(decisionDoneWords("90455", "keep", { kept: true })).toBe(
        "You kept conversion 90455 on hold. Saved in Platform activity.",
      );
    });

    it("a row kept since the preview has its own words, and says the reason was not saved (#5218 round 3 delta, Low 2)", () => {
      expect(decisionRefusalWords("kept_since_preview")).toBe(
        "Another admin kept it on hold after you opened it, so your reason was not saved. Their note is under Update note; pick it to change the note",
      );
      // #5218 round 4 Low 1: a cause true on every path that empties the box,
      // including a Release that stays open when the Keep card turns into Update note.
      expect(REASON_CLEARED).toBe(
        "The reason you typed was cleared, because this conversion changed after you opened it. Pick a decision above to go on.",
      );
    });

    it("the two note refusals read as words", () => {
      expect(decisionRefusalWords("already_kept")).toBe(
        "The note is the same as the one already saved, so nothing changed",
      );
      expect(decisionRefusalWords("note_changed")).toBe(
        "Someone changed the note after you opened it, so yours was not saved. Read the new note and try again",
      );
    });

    it("an unknown Keep or note change settles only on a preview that shows the note it sent; an unknown Release only when nothing is open", () => {
      const sent = "Partner called back today";
      expect(
        unknownSettledBy({ decision: "keep", note: sent }, noteOnly({}, sent)),
      ).toBe(true);
      expect(
        unknownSettledBy(
          { decision: "keep", note: `  ${sent} ` },
          noteOnly({}, sent),
        ),
      ).toBe(true);
      expect(
        unknownSettledBy({ decision: "keep", note: sent }, noteOnly()),
      ).toBe(false);
      expect(
        unknownSettledBy(
          { decision: "keep", note: sent },
          heldPreview(heldRow()).summary,
        ),
      ).toBe(false);
      expect(
        unknownSettledBy(
          { decision: "release", note: sent },
          noteOnly({}, sent),
        ),
      ).toBe(false);
      const closed = heldPreview(
        heldRow({
          open_hold: false,
          release: {
            possible: false,
            restores_to: null,
            refusal: "already_released",
          },
        }),
      ).summary;
      expect(
        unknownSettledBy({ decision: "release", note: sent }, closed),
      ).toBe(true);
      expect(unknownSettledBy({ decision: "keep", note: sent }, closed)).toBe(
        true,
      );
    });
  });
});
