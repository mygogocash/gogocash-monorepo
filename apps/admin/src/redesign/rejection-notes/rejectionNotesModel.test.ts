import { describe, expect, it } from "vitest";

import type { AdminV2UnmappedRejectionNote } from "@gogocash/contracts";

import {
  changedMessage,
  exampleOrderHref,
  filterWaitingNotes,
  isRouteNotLive,
  noteSummary,
  parseRejectionNotesTab,
  partnerName,
  partnerOptions,
  reasonTypeLabel,
  savedByLine,
  savedMessage,
  waitingTotals,
} from "./rejectionNotesModel";

function note(
  overrides: Partial<AdminV2UnmappedRejectionNote>,
): AdminV2UnmappedRejectionNote {
  return {
    note_key: "due to fraudulent activity detected",
    sample_note: "Due to fraudulent activity detected.",
    source: "involve",
    sightings: 1476,
    first_seen_at: "2026-09-02T03:00:00.000Z",
    last_seen_at: "2026-10-27T09:10:00.000Z",
    example_conversion_ids: [600001],
    ...overrides,
  };
}

describe("rejectionNotesModel (#4204)", () => {
  it("reads the tab from the address, waiting unless it says saved", () => {
    expect(parseRejectionNotesTab("saved")).toBe("saved");
    expect(parseRejectionNotesTab(null)).toBe("waiting");
    expect(parseRejectionNotesTab("anything")).toBe("waiting");
  });

  it("names each reason type in the team's words, and an unknown type as Other", () => {
    expect(reasonTypeLabel("cancelled_or_returned")).toBe(
      "Cancelled or returned",
    );
    expect(reasonTypeLabel("another_link")).toBe(
      "Bought through another link / not tracked to us",
    );
    expect(reasonTypeLabel("a_type_added_later")).toBe("Other");
  });

  it("names the partner networks, keeps an unknown one as sent, and never prints blank", () => {
    expect(partnerName("involve")).toBe("Involve Asia");
    expect(partnerName("optimise")).toBe("Optimise");
    expect(partnerName("accesstrade")).toBe("Accesstrade");
    expect(partnerName("newnet")).toBe("newnet");
    expect(partnerName(null)).toBe("Unknown partner");
    expect(partnerName("")).toBe("Unknown partner");
  });

  it("sums the frames: notes waiting and the rejected orders behind them", () => {
    expect(
      waitingTotals([note({ sightings: 1476 }), note({ sightings: 9 })]),
    ).toEqual({ notes: 2, orders: 1485 });
    expect(waitingTotals([])).toEqual({ notes: 0, orders: 0 });
  });

  it("writes the note's line: partner, order count with commas, last seen", () => {
    expect(noteSummary(note({}))).toMatch(
      /^Involve Asia · 1,476 orders · Last seen \d{2}\/\d{2}\/2026 · \d{2}:\d{2}$/,
    );
    expect(noteSummary(note({ sightings: 1 }))).toContain("· 1 order ·");
  });

  it("offers All partners then each partner once, by name", () => {
    expect(
      partnerOptions([
        note({ source: "optimise" }),
        note({ source: "involve" }),
        note({ source: "involve" }),
      ]),
    ).toEqual([
      { value: "", label: "All partners" },
      { value: "involve", label: "Involve Asia" },
      { value: "optimise", label: "Optimise" },
    ]);
  });

  it("filters by partner and by every word typed, in either case", () => {
    const rows = [
      note({
        note_key: "a",
        sample_note: "Duplicate order",
        source: "optimise",
      }),
      note({
        note_key: "b",
        sample_note: "Order cancelled by buyer",
        source: "involve",
      }),
    ];
    expect(
      filterWaitingNotes(rows, { partner: "involve", search: "" }).map(
        (row) => row.note_key,
      ),
    ).toEqual(["b"]);
    expect(
      filterWaitingNotes(rows, { partner: "", search: "  ORDER  buyer " }).map(
        (row) => row.note_key,
      ),
    ).toEqual(["b"]);
    expect(filterWaitingNotes(rows, { partner: "", search: "" })).toHaveLength(
      2,
    );
  });

  it("1B message names the type and how many rejected orders now show it", () => {
    expect(savedMessage({ type: "repeat", sightings: 1476 })).toBe(
      "Saved as “Repeat order”. 1,476 rejected orders with this note now show it.",
    );
    expect(savedMessage({ type: "other", sightings: 1 })).toBe(
      "Saved as “Other”. 1 rejected order with this note now shows it.",
    );
  });

  it("1D change message names the new type and the old one", () => {
    expect(changedMessage({ type: "repeat", previous_type: "other" })).toBe(
      "Changed to “Repeat order”. It was “Other”.",
    );
    expect(changedMessage({ type: "repeat", previous_type: null })).toBe(
      "Changed to “Repeat order”.",
    );
  });

  it("says who saved a type and when, even when the admin is gone", () => {
    expect(
      savedByLine({
        mapped_by: "a1",
        mapped_by_label: "admin@gogocash.co",
        mapped_at: "2026-10-20T07:00:00.000Z",
      }),
    ).toMatch(/^admin@gogocash\.co · 20\/10\/2026 · \d{2}:\d{2}$/);
    expect(
      savedByLine({
        mapped_by: "a9",
        mapped_by_label: null,
        mapped_at: "2026-10-20T07:00:00.000Z",
      }),
    ).toMatch(/^Admin a9 \(no longer an admin\) · 20\/10\/2026/);
  });

  it("opens an example order on the Conversions list, filtered to it", () => {
    expect(exampleOrderHref(600001)).toBe(
      "/conversion?key=conversion_id&search=600001",
    );
  });

  it("reads a 404 as a route that is not live yet, anything else as a failure", () => {
    expect(isRouteNotLive({ status: 404 })).toBe(true);
    expect(isRouteNotLive({ status: 500 })).toBe(false);
    expect(isRouteNotLive(new Error("network"))).toBe(false);
    expect(isRouteNotLive(null)).toBe(false);
  });
});
