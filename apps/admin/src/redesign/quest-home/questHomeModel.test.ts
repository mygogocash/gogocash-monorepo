import { describe, expect, it } from "vitest";

import {
  FIXTURE_LIVE_OFF,
  FIXTURE_LIVE_ON,
  FIXTURE_LEADERBOARD,
  FIXTURE_NOVEMBER,
  FIXTURE_NOW_FROM_25TH_MS,
  FIXTURE_NOW_MS,
  FIXTURE_OCTOBER,
} from "./questHomeFixtures";
import {
  brandsEarningPoints,
  daysLeftLabel,
  isLiveScoringOn,
  leaderboardHomeStats,
  nextMonthName,
  otherQuestsRunningOrNext,
  pickCurrentQuest,
  pickNextMonthQuest,
  prizePoolTotal,
  questDisplayName,
  questHomeStatusWord,
  shouldWarnNextMonthMissing,
} from "./questHomeModel";

describe("quest home model", () => {
  it("names a quest from its label or the default month shape", () => {
    expect(questDisplayName(FIXTURE_OCTOBER)).toBe("GGC October 2026");
    expect(questDisplayName({ ...FIXTURE_OCTOBER, name: undefined })).toMatch(
      /^GGQ October/,
    );
  });

  it("picks the quest covering now and next month", () => {
    const list = [FIXTURE_OCTOBER, FIXTURE_NOVEMBER];
    expect(pickCurrentQuest(list, FIXTURE_NOW_MS)?._id).toBe("q_oct_2026");
    expect(pickNextMonthQuest(list, FIXTURE_NOW_MS)?._id).toBe("q_nov_2026");
    expect(pickCurrentQuest([], FIXTURE_NOW_MS)).toBeNull();
  });

  it("maps Running and days left", () => {
    expect(questHomeStatusWord(FIXTURE_OCTOBER, FIXTURE_NOW_MS)).toBe(
      "Running",
    );
    expect(daysLeftLabel(FIXTURE_OCTOBER.end_date, FIXTURE_NOW_MS)).toMatch(
      /days left$/,
    );
  });

  it("sums the prize pool and brands earning points", () => {
    expect(prizePoolTotal(FIXTURE_OCTOBER.rewards)).toBe(3000);
    expect(brandsEarningPoints(FIXTURE_OCTOBER.tasks)).toBe(2);
  });

  it("reads top board stats from the leaderboard", () => {
    const stats = leaderboardHomeStats(FIXTURE_LEADERBOARD);
    expect(stats.membersWithPoints).toBe(3);
    expect(stats.pointsOnBoard).toBe(2000);
    expect(stats.top5).toHaveLength(3);
  });

  it("warns from the 25th when next month is missing", () => {
    expect(shouldWarnNextMonthMissing(FIXTURE_NOW_MS, false)).toBe(false);
    expect(shouldWarnNextMonthMissing(FIXTURE_NOW_FROM_25TH_MS, false)).toBe(
      true,
    );
    expect(shouldWarnNextMonthMissing(FIXTURE_NOW_FROM_25TH_MS, true)).toBe(
      false,
    );
    expect(nextMonthName(FIXTURE_NOW_MS)).toBe("November");
  });

  it("lists other running or next quests", () => {
    const rows = otherQuestsRunningOrNext(
      [FIXTURE_OCTOBER, FIXTURE_NOVEMBER],
      "q_oct_2026",
      FIXTURE_NOW_MS,
    );
    expect(rows.map((row) => row._id)).toEqual(["q_nov_2026"]);
  });

  it("reads the live-scoring flag", () => {
    expect(isLiveScoringOn(FIXTURE_LIVE_ON)).toBe(true);
    expect(isLiveScoringOn(FIXTURE_LIVE_OFF)).toBe(false);
    expect(isLiveScoringOn(null)).toBe(false);
  });
});
