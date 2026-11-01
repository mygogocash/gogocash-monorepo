import { describe, expect, it, vi } from "vitest";

import { buildQuestCampaignFormData } from "@/components/quest/questCampaignFormData";

import {
  buildCreateQuestCampaignFormData,
  formDataSnapshot,
  toCampaignFormInput,
  validateCreateQuestForLaunch,
} from "./createQuestLaunch";
import { fixtureDraftReadyToLaunch } from "./createQuestFixtures";

describe("create quest launch", () => {
  it("builds the same campaign FormData as the classic create", () => {
    const draft = fixtureDraftReadyToLaunch();
    const redesign = buildCreateQuestCampaignFormData(draft, {
      requestKey: "quest-media:parity",
    });
    const classic = buildQuestCampaignFormData(
      toCampaignFormInput(draft, "quest-media:parity"),
    );
    expect(formDataSnapshot(redesign)).toEqual(formDataSnapshot(classic));
    expect(formDataSnapshot(redesign).name).toBe("GGQ November 2026");
    expect(formDataSnapshot(redesign).banner_en).toContain("banner-en.png");
  });

  it("refuses a start time that is not in the future", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-15T12:00:00.000Z"));
    const draft = fixtureDraftReadyToLaunch();
    draft.startDate = "2026-11-01T00:00";
    draft.endDate = "2026-11-30T23:59";
    expect(validateCreateQuestForLaunch(draft)).toMatch(/future/i);
    vi.useRealTimers();
  });
});
