import { describe, expect, it } from "vitest";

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
