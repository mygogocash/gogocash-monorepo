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

  it("names each pop-up's platforms on its row (#5117)", () => {
    const drafts = FIXTURE_POPUPS_1A.map(serverPopupToDraft);
    drafts[0] = { ...drafts[0]!, platforms: ["web"] };
    const rows = popupRows(drafts, POPUPS_FIXTURE_NOW, "Asia/Bangkok");
    expect(rows.map((row) => row.platformsLabel)).toEqual([
      "Web",
      "Web, iOS, Android",
      "Web, iOS, Android",
    ]);
  });

  it("reads a pop-up saved before platforms existed as every platform (#5117)", () => {
    const legacy: Partial<(typeof FIXTURE_POPUPS_1A)[number]> = {
      ...FIXTURE_POPUPS_1A[0]!,
    };
    delete legacy.platforms;
    const draft = serverPopupToDraft(
      legacy as (typeof FIXTURE_POPUPS_1A)[number],
    );
    expect(draft.platforms).toEqual(["web", "ios", "android"]);
    expect(popupSnapshot([draft])[0]!.platforms).toEqual([
      "web",
      "ios",
      "android",
    ]);
  });

  it("counts a platform change as one value, and an equal list as none (#5117)", () => {
    const drafts = FIXTURE_POPUPS_1A.map(serverPopupToDraft);
    const saved = popupSnapshot(drafts);
    // A fresh array with the same platforms is not a change.
    drafts[0] = { ...drafts[0]!, platforms: ["web", "ios", "android"] };
    expect(countPopupChanges(drafts, saved)).toBe(0);
    drafts[0] = { ...drafts[0]!, platforms: ["web"] };
    expect(countPopupChanges(drafts, saved)).toBe(1);
  });
});
