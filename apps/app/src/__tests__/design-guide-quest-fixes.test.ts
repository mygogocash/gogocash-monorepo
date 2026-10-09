import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { questDaysLeft, questDaysLeftLine, questMonthChart, questRound } from "@mobile/screens/guide/quest/questGuideModel";

// A live round 1–31 Oct 2026; the end date is inclusive (mapQuestWindow).
const ROUND = questRound({ endPath: "2026-10-31", startPath: "2026-10-01" }, new Date(2026, 9, 8, 12));

describe("quest guide fixes (preview bug pass)", () => {
  it("days left > given the round's last day > then 0, so the band can say it is the last day", () => {
    expect(questDaysLeft(ROUND, new Date(2026, 9, 31, 18))).toBe(0);
  });

  it("days left > given the day after the round's last day > then below 0, so the band can say the round has ended", () => {
    expect(questDaysLeft(ROUND, new Date(2026, 10, 1, 9))).toBe(-1);
  });

  it("days-left line > given several days left > then the drawn line with the number", () => {
    expect(questDaysLeftLine(23)).toEqual({ text: "GoGoQuest · {days} days left", values: { days: 23 } });
  });

  it("days-left line > given one day left > then it says 1 day, not '1 days'", () => {
    expect(questDaysLeftLine(1)).toEqual({ text: "GoGoQuest · 1 day left" });
  });

  it("days-left line > given the round's last day > then it says last day, like the team's Quest page", () => {
    expect(questDaysLeftLine(0)).toEqual({ text: "GoGoQuest · Last day of this round" });
  });

  it("days-left line > given the round is over > then it says the round has ended, like the team's Quest page", () => {
    expect(questDaysLeftLine(-1)).toEqual({ text: "GoGoQuest · This round has ended" });
  });

  it("month chart > given rows out of date order > then the last four by start date show, oldest first", () => {
    const bars = questMonthChart(
      [
        { key: "2026-10-01_2026-10-31", points: 400 },
        { key: "2026-06-01_2026-06-30", points: 100 },
        { key: "2026-09-01_2026-09-30", points: 300 },
        { key: "2026-07-01_2026-07-31", points: 200 },
        { key: "2026-08-01_2026-08-31", points: 250 },
      ],
      "2026-10-01",
    );
    expect(bars.map((bar) => bar.month)).toEqual([6, 7, 8, 9]);
    expect(bars.map((bar) => bar.points)).toEqual([200, 250, 300, 400]);
  });

  it("month chart > given this round's row is not the newest > then only this round's bar is green", () => {
    const bars = questMonthChart(
      [
        { key: "2026-09-01_2026-09-30", points: 300 },
        { key: "2026-10-01_2026-10-31", points: 400 },
        { key: "2026-11-01_2026-11-30", points: 50 },
      ],
      "2026-10-01",
    );
    expect(bars.map((bar) => bar.current)).toEqual([false, true, false]);
  });

  it("month chart > given no live round > then no bar is green", () => {
    const bars = questMonthChart([{ key: "2026-09-01_2026-09-30", points: 300 }], null);
    expect(bars.map((bar) => bar.current)).toEqual([false]);
  });

  it("month chart > given two quests in the same month > then every bar has its own key", () => {
    const bars = questMonthChart(
      [
        { key: "2026-10-01_2026-10-31", points: 400 },
        { key: "2026-10-05_2026-10-20", points: 90 },
        { key: "2026-10-01_2026-10-31", points: 10 },
      ],
      "2026-10-01",
    );
    const keys = bars.map((bar) => bar.key);
    expect(keys.every((key) => typeof key === "string" && key.length > 0)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("days-left line > given Thai > then every case reads in Thai, not English", () => {
    const thai = [-1, 0, 1, 5].map((days) => {
      const line = questDaysLeftLine(days);
      return translateCopy(line.text, "th", line.values);
    });
    expect(thai).toEqual([
      "GoGoQuest · รอบนี้จบแล้ว",
      "GoGoQuest · วันสุดท้ายของรอบนี้",
      "GoGoQuest · เหลือ 1 วัน",
      "GoGoQuest · เหลือ 5 วัน",
    ]);
  });
});
