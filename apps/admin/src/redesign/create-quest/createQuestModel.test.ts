import { describe, expect, it } from "vitest";

import { bangkokDateTimeInputToISOString } from "@/components/quest/questDateTime";
import {
  aboutStepReady,
  canLaunch,
  emptyBrandTask,
  emptyCreateQuestDraft,
  missingRequiredPictureLabels,
  nameAfterStartChange,
  prizesStepReady,
  prizePoolThb,
  tasksStepReady,
} from "./createQuestModel";
import {
  fixtureDraftMissingPictures,
  fixtureDraftReadyToLaunch,
  FIXTURE_PRIZES,
} from "./createQuestFixtures";

describe("create quest model", () => {
  it("suggests a GGQ name from the start month", () => {
    const draft = emptyCreateQuestDraft(new Date("2026-10-15T00:00:00.000Z"));
    expect(draft.name).toMatch(/^GGQ /);
    const renamed = nameAfterStartChange(draft, "2026-12-01T00:00");
    expect(renamed).toBe("GGQ December 2026");
  });

  it("keeps a custom name when the start date moves", () => {
    const draft = emptyCreateQuestDraft(new Date("2026-10-15T00:00:00.000Z"));
    draft.name = "Sponsor Black Friday";
    expect(nameAfterStartChange(draft, "2026-12-01T00:00")).toBe(
      "Sponsor Black Friday",
    );
  });

  it("defaults the window to next month, 00:00 to 23:59 Bangkok", () => {
    const draft = emptyCreateQuestDraft(new Date("2026-10-15T00:00:00.000Z"));
    expect(draft.startDate).toBe("2026-11-01T00:00");
    expect(draft.endDate).toBe("2026-11-30T23:59");
  });

  it("saves the default end as 16:59 UTC, which is 23:59 in Bangkok", () => {
    const draft = emptyCreateQuestDraft(new Date("2026-10-15T00:00:00.000Z"));
    // The save path reads the field as Bangkok time (UTC+7).
    expect(bangkokDateTimeInputToISOString(draft.endDate)).toBe(
      "2026-11-30T16:59:00.000Z",
    );
  });

  it("rolls a December draft's default end into January", () => {
    const draft = emptyCreateQuestDraft(new Date("2026-12-10T00:00:00.000Z"));
    expect(draft.endDate).toBe("2027-01-31T23:59");
  });

  it("blocks about until the four required pictures exist", () => {
    const missing = fixtureDraftMissingPictures();
    expect(aboutStepReady(missing)).toBe(false);
    expect(missingRequiredPictureLabels(missing.banners)).toEqual([
      "Main · Thai",
      "Main · English",
      "Left · Thai",
      "Left · English",
    ]);
    expect(aboutStepReady(fixtureDraftReadyToLaunch())).toBe(true);
  });

  it("needs five tasks and one funded prize to launch", () => {
    const ready = fixtureDraftReadyToLaunch();
    expect(tasksStepReady(ready)).toBe(true);
    expect(prizesStepReady(ready)).toBe(true);
    expect(canLaunch(ready)).toBe(true);

    ready.tasks = [emptyBrandTask(0)];
    expect(tasksStepReady(ready)).toBe(false);
    expect(canLaunch(ready)).toBe(false);
  });

  it("sums the prize pool", () => {
    expect(prizePoolThb(FIXTURE_PRIZES)).toBe(2500);
  });
});
