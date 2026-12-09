import { describe, expect, it } from "vitest";

import type { ResponseQuestDate } from "@/types/quest";

import {
  generalCampaignInput,
  generalChanged,
  generalFromQuest,
  generalLocks,
  generalFieldsMoved,
  generalOutcome,
  generalProblems,
  generalScheduleChanged,
  questMoved,
  refusedCopyPassed,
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
  it("given null or undefined typed in an empty share link > no date or link change, as the save sends it (#7485 review)", () => {
    const draft = generalFromQuest(QUEST);
    expect(
      generalScheduleChanged({ ...draft, facebookPost: "null" }, QUEST),
    ).toBe(false);
    expect(
      generalScheduleChanged({ ...draft, line: " undefined " }, QUEST),
    ).toBe(false);
    expect(
      generalScheduleChanged({ ...draft, line: "https://line.me/x" }, QUEST),
    ).toBe(true);
  });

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

  it("counts each card line as the API's @MaxLength(160) does: each Thai mark is one", () => {
    const draft = generalFromQuest(QUEST);
    // 27 times "สวัสดี" is 108 characters to a reader but 162 to the API.
    const thai = "สวัสดี".repeat(27);
    expect(generalProblems({ ...draft, cardTh: thai }, QUEST)).toEqual([
      {
        field: "cardTh",
        message:
          "The Thai card line is 160 characters at most, each Thai mark counted.",
      },
    ]);
    expect(
      generalProblems({ ...draft, cardTh: thai.slice(0, 160) }, QUEST),
    ).toEqual([]);
    // A surrogate pair is one, as the API counts it.
    expect(
      generalProblems({ ...draft, cardEn: "🎉".repeat(160) }, QUEST),
    ).toEqual([]);
    expect(
      generalProblems({ ...draft, cardEn: "🎉".repeat(161) }, QUEST)[0]?.field,
    ).toBe("cardEn");
    // So is a name's: 120 party poppers are 240 code units and still fit.
    expect(
      generalProblems({ ...draft, name: "🎉".repeat(120) }, QUEST),
    ).toEqual([]);
  });

  it("tells this step's own fields from a save that moved only the revisions", () => {
    const moved = {
      ...QUEST,
      config_revision: (QUEST.config_revision ?? 0) + 1,
    };
    expect(generalFieldsMoved(QUEST, moved)).toBe(false);
    expect(generalFieldsMoved(QUEST, { ...moved, name: "Renamed" })).toBe(true);
    // A date moved within the minute the boxes show is still a move.
    expect(
      generalFieldsMoved(QUEST, {
        ...moved,
        start_date: "2026-12-31T17:00:30.000Z",
      }),
    ).toBe(true);
    expect(
      generalFieldsMoved(QUEST, {
        ...moved,
        end_date: "2027-01-31T16:59:59.000Z",
      }),
    ).toBe(true);
    // The same instant written another way is not.
    expect(
      generalFieldsMoved(QUEST, {
        ...moved,
        start_date: "2026-12-31T17:00:00Z",
      }),
    ).toBe(false);
    expect(
      generalFieldsMoved(QUEST, {
        ...moved,
        banner_en: "https://media.test/n.png",
      }),
    ).toBe(true);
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

  it("given a picture-only save > never counts it saved: a new picture may be someone else's", () => {
    const base = { ...QUEST, banner_en: "https://media.example/old.png" };
    const file = new File(["x"], "hero.png", { type: "image/png" });
    const plain = generalFromQuest(base);
    const sent = {
      base,
      draft: { ...plain, banners: { ...plain.banners, bannerEn: file } },
    };
    // Someone else's save moved only the revision: the picture did not go.
    expect(generalOutcome(sent, { ...base, config_revision: 9 })).toBe(
      "notSaved",
    );
    // Someone else changed another picture: ours is still the old one.
    expect(
      generalOutcome(sent, {
        ...base,
        banner_th: "https://media.example/th.png",
        campaign_revision: 4,
      }),
    ).toBe("other");
    expect(
      generalOutcome(sent, {
        ...base,
        banner_en: "https://media.example/new.png",
        campaign_revision: 4,
      }),
    ).toBe("unsure");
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

describe("editQuestModel: CodeRabbit round on #7485", () => {
  it("a refused schedule save waits for the config revision; any other save for either revision", () => {
    const draft = generalFromQuest(QUEST);
    const renamed = { base: QUEST, draft: { ...draft, name: "Renamed" } };
    const dated = {
      base: QUEST,
      draft: { ...draft, line: "https://line.me/x" },
    };
    const campaignOnly = {
      ...QUEST,
      campaign_revision: 4,
    } as ResponseQuestDate;
    const configOnly = { ...QUEST, config_revision: 8 } as ResponseQuestDate;
    expect(refusedCopyPassed(renamed, QUEST)).toBe(false);
    expect(refusedCopyPassed(renamed, campaignOnly)).toBe(true);
    expect(refusedCopyPassed(renamed, configOnly)).toBe(true);
    expect(refusedCopyPassed(dated, QUEST)).toBe(false);
    expect(refusedCopyPassed(dated, campaignOnly)).toBe(false);
    expect(refusedCopyPassed(dated, configOnly)).toBe(true);
  });
});

describe("editQuestModel: CodeRabbit round on #7485, stored seconds", () => {
  it("a date box left as read sends the stored instant exactly; a changed box sends its minute", () => {
    const base = {
      ...QUEST,
      start_date: "2026-12-31T17:00:30.000Z",
      end_date: "2027-01-31T16:59:59.000Z",
    } as ResponseQuestDate;
    const draft = { ...generalFromQuest(base), name: "Renamed" };
    expect(generalScheduleChanged(draft, base)).toBe(false);
    const input = generalCampaignInput(base, draft);
    expect(input.startDate).toBe("2026-12-31T17:00:30.000Z");
    expect(input.endDate).toBe("2027-01-31T16:59:59.000Z");
    const moved = generalCampaignInput(base, {
      ...draft,
      startDate: "2027-01-02T00:00",
    });
    expect(moved.startDate).toBe("2027-01-01T17:00:00.000Z");
  });
});
