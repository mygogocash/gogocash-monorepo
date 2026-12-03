import { describe, expect, it } from "vitest";

import type { ResponseQuestDate } from "@/types/quest";

import {
  generalCampaignInput,
  generalChanged,
  generalFromQuest,
  generalLocks,
  generalOutcome,
  generalProblems,
  questMoved,
} from "./editQuestModel";

const QUEST = {
  _id: "q1",
  name: "GGQ January 2027",
  quest_type: "sponsor",
  campaign_revision: 3,
  config_revision: 7,
  start_date: "2026-12-31T17:00:00.000Z",
  end_date: "2027-01-31T16:59:00.000Z",
  facebook_page: "null",
  facebook_post: "",
  line: "",
} as unknown as ResponseQuestDate;

describe("editQuestModel", () => {
  it("reads Bangkok dates and drops the old null sentinels", () => {
    const draft = generalFromQuest(QUEST);
    expect(draft.startDate).toBe("2027-01-01T00:00");
    expect(draft.endDate).toBe("2027-01-31T23:59");
    expect(draft.facebookPage).toBe("");
    expect(generalChanged(draft, QUEST)).toBe(false);
  });

  it("counts a picked picture as a change", () => {
    const draft = generalFromQuest(QUEST);
    const file = new File(["x"], "hero.png", { type: "image/png" });
    expect(
      generalChanged(
        { ...draft, banners: { ...draft.banners, bannerEn: file } },
        QUEST,
      ),
    ).toBe(true);
  });

  it("checks the name length and the order of the dates", () => {
    const draft = generalFromQuest(QUEST);
    expect(generalProblems(draft, QUEST)).toEqual([]);
    expect(
      generalProblems({ ...draft, name: "x".repeat(121) }, QUEST)[0]?.field,
    ).toBe("name");
    expect(generalProblems({ ...draft, name: "x".repeat(120) }, QUEST)).toEqual(
      [],
    );
    expect(
      generalProblems({ ...draft, endDate: draft.startDate }, QUEST)[0]
        ?.message,
    ).toBe("The end time must be after the start time.");
    expect(generalProblems({ ...draft, startDate: "" }, QUEST)[0]?.field).toBe(
      "startDate",
    );
  });

  it("refuses a cleared name, but lets a quest that never had one save", () => {
    const draft = generalFromQuest(QUEST);
    expect(generalProblems({ ...draft, name: "  " }, QUEST)[0]).toEqual({
      field: "name",
      message: "Enter a name. A quest's name can be changed, not removed.",
    });
    const unnamed = { ...QUEST, name: "" };
    expect(generalProblems(generalFromQuest(unnamed), unnamed)).toEqual([]);
  });

  it("builds the save on the opened revisions and keeps the kind", () => {
    const input = generalCampaignInput(QUEST, generalFromQuest(QUEST));
    expect(input).toMatchObject({
      questId: "q1",
      campaignRevision: 3,
      configRevision: 7,
      questType: "sponsor",
      startDate: "2026-12-31T17:00:00.000Z",
    });
  });

  it("tells a moved quest by either revision, never by an older copy", () => {
    expect(questMoved(QUEST, { ...QUEST })).toBe(false);
    expect(questMoved(QUEST, { ...QUEST, campaign_revision: 4 })).toBe(true);
    expect(questMoved(QUEST, { ...QUEST, config_revision: 8 })).toBe(true);
    expect(questMoved(QUEST, { ...QUEST, campaign_revision: 2 })).toBe(false);
  });

  it("reads an unclear save's outcome from a later read", () => {
    const draft = { ...generalFromQuest(QUEST), name: "Renamed" };
    const sent = { base: QUEST, draft };
    expect(generalOutcome(sent, QUEST)).toBe("notSaved");
    expect(
      generalOutcome(sent, { ...QUEST, name: "Renamed", campaign_revision: 4 }),
    ).toBe("saved");
    expect(
      generalOutcome(sent, { ...QUEST, name: "Other", campaign_revision: 4 }),
    ).toBe("other");
    // Only another step's save moved the quest: this one did not land.
    expect(generalOutcome(sent, { ...QUEST, config_revision: 8 })).toBe(
      "notSaved",
    );
  });

  it("locks everything when the capabilities are unknown", () => {
    expect(generalLocks(undefined)).toEqual({ schedule: true, pictures: true });
    expect(
      generalLocks({
        can_edit_campaign_economics: true,
        can_edit_presentation: false,
      } as never),
    ).toEqual({ schedule: false, pictures: true });
  });
});
