import { describe, expect, it } from "vitest";

import { FIXTURE_POPUPS_1A, POPUPS_FIXTURE_NOW } from "./popupFixtures";
import {
  countPopupChanges,
  popupDurationLabel,
  popupRows,
  popupSnapshot,
  popupStatusLabel,
  serverPopupToDraft,
} from "./popupModel";

describe("popupModel", () => {
  it("maps contract statuses to board words", () => {
    expect(popupStatusLabel("Active")).toBe("Showing");
    expect(popupStatusLabel("Scheduled")).toBe("Starts later");
    expect(popupStatusLabel("Needs image")).toBe("Needs a picture");
    expect(popupStatusLabel("Disabled")).toBe("Switched off");
    expect(popupStatusLabel("Ended")).toBe("Ended");
  });

  it("labels duration options for the list", () => {
    expect(popupDurationLabel("3")).toBe("3 seconds");
    expect(popupDurationLabel("5")).toBe("5 seconds");
    expect(popupDurationLabel("until_close")).toBe("Until closed");
  });

  it("builds three rows with board status words (1A fixture)", () => {
    const drafts = FIXTURE_POPUPS_1A.map(serverPopupToDraft);
    const rows = popupRows(drafts, POPUPS_FIXTURE_NOW, "Asia/Bangkok");
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.status)).toEqual([
      "Showing",
      "Starts later",
      "Needs a picture",
    ]);
    expect(rows.map((row) => row.label)).toEqual([
      "Pop-up 1",
      "Pop-up 2",
      "Pop-up 3",
    ]);
    expect(rows.filter((row) => row.outlined).map((row) => row.key)).toEqual([
      "popup-1",
      "popup-2",
    ]);
  });

  it("counts dirty values against the saved snapshot", () => {
    const drafts = FIXTURE_POPUPS_1A.map(serverPopupToDraft);
    const saved = popupSnapshot(drafts);
    expect(countPopupChanges(drafts, saved)).toBe(0);
    drafts[0] = { ...drafts[0]!, link: "https://changed.example" };
    expect(countPopupChanges(drafts, saved)).toBe(1);
  });
});
