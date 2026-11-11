/**
 * Rejection notes view in the address (#5707 S13).
 *
 * `tab=saved` is Saved notes. Waiting omits `tab`. Anything else, including
 * `waiting`, a different case or surrounding spaces, reads as Waiting and is
 * stripped. `partner` is the waiting list's partner control; an empty value
 * is All and is omitted. Search words are not this module's to write.
 */
import { describe, expect, it } from "vitest";

import {
  notesPartnerPatch,
  notesTabCorrection,
  savedNotesHref,
  waitingNotesHref,
} from "./rejectionNotesAddress";

const PATH = "/conversion/rejection-notes";

describe("rejection notes view in the address", () => {
  it("keeps only an exact saved tab, and strips every other tab word", () => {
    expect(notesTabCorrection(new URLSearchParams())).toEqual({});
    expect(notesTabCorrection(new URLSearchParams("tab=saved"))).toEqual({});
    expect(
      notesTabCorrection(
        new URLSearchParams("tab=saved&partner=involve&search=fraud&page=2"),
      ),
    ).toEqual({});
    for (const raw of ["waiting", "Waiting", "Saved", " saved", "saved ", ""]) {
      expect(
        notesTabCorrection(
          new URLSearchParams(`tab=${encodeURIComponent(raw)}`),
        ),
      ).toEqual({ tab: null });
    }
  });

  it("writes a partner exactly, and omits All", () => {
    expect(notesPartnerPatch("")).toEqual({ partner: null });
    expect(notesPartnerPatch("involve")).toEqual({ partner: "involve" });
    expect(notesPartnerPatch("NewNet")).toEqual({ partner: "NewNet" });
    expect(notesPartnerPatch(" involve")).toEqual({ partner: " involve" });
  });

  it("builds a waiting address that keeps the partner, and a saved address", () => {
    expect(waitingNotesHref("")).toBe(PATH);
    expect(waitingNotesHref("involve")).toBe(`${PATH}?partner=involve`);
    expect(waitingNotesHref("NewNet")).toBe(`${PATH}?partner=NewNet`);
    expect(savedNotesHref()).toBe(`${PATH}?tab=saved`);
  });
});
