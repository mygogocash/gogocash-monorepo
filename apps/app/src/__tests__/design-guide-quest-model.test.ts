import { describe, expect, it } from "vitest";

import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";
import {
  questAvatarLetter,
  questDaysLeft,
  QUEST_GUIDE_SAMPLE_PRIZES,
  questGap,
  questGuidePrizes,
  questGuideSampleTasks,
  questGuideTaskFromRow,
  questMonthBars,
  questPrizeBands,
  questPrizeForRank,
  questPrizeTopRank,
  questRound,
  questRoundProgress,
  questShopShare,
  readQuestNumber,
} from "@mobile/screens/guide/quest/questGuideModel";

const NOW = new Date(2026, 9, 8, 12); // 8 Oct 2026, the drawing's day

describe("quest guide model (owner: tasks and rounds are monthly, 2026-10-08)", () => {
  it("round > given no live window > then the round is this calendar month", () => {
    const round = questRound(null, NOW);
    expect(round.start.getDate()).toBe(1);
    expect(round.end.getMonth()).toBe(9);
    expect(round.end.getDate()).toBe(31);
  });

  it("round > given a live window > then its own start and end dates are used", () => {
    const round = questRound({ endPath: "2026-10-20", startPath: "2026-10-05" }, NOW);
    expect(round.start.getDate()).toBe(5);
    expect(round.end.getDate()).toBe(20);
  });

  it("days left > given 8 Oct in a round ending 31 Oct > then 23 days are left (the drawing)", () => {
    expect(questDaysLeft(questRound(null, NOW), NOW)).toBe(23);
  });

  it("round line > given 8 Oct > then the line is 23% along, as drawn", () => {
    expect(Math.round(questRoundProgress(questRound(null, NOW), NOW) * 100)).toBe(23);
  });

  it("sample prizes > given each rank > then 1st 1,500, 2nd 1,000, 3rd 700, 4–5th 400, 6–10th 200, after that none", () => {
    // The design drawing's numbers, shown only in the fixtures (design preview) build.
    expect([1, 2, 3, 4, 5, 6, 10, 11].map((rank) => questPrizeForRank(QUEST_GUIDE_SAMPLE_PRIZES, rank))).toEqual([1500, 1000, 700, 400, 400, 200, 200, null]);
  });

  // The live quest's own prize list (production, Oct 2026): what the payout pays.
  const LIVE_PRIZES = [
    { rank: 1, reward: 1200 },
    { rank: 2, reward: 800 },
    { rank: 3, reward: 500 },
    { rank: 4, reward: 300 },
    { rank: 5, reward: 200 },
  ];

  it("prizes > given the live quest's list > then each rank gets its own amount and rank 6 gets nothing", () => {
    expect([1, 2, 5, 6].map((rank) => questPrizeForRank(LIVE_PRIZES, rank))).toEqual([1200, 800, 200, null]);
    expect(questPrizeTopRank(LIVE_PRIZES)).toBe(5);
    expect(questPrizeTopRank([])).toBe(0);
    // "Finish in the top N" must not promise cash to ranks in a gap: 1-3 and 10 paid -> the top 3.
    expect(questPrizeTopRank([{ rank: 1, reward: 900 }, { rank: 2, reward: 500 }, { rank: 3, reward: 300 }, { rank: 10, reward: 100 }])).toBe(3);
    // Nothing for 1st means no unbroken run from the top at all.
    expect(questPrizeTopRank([{ rank: 2, reward: 500 }])).toBe(0);
  });

  it("prize bands > given ranks sharing an amount > then they merge into one band, as the drawing's 4–5 and 6–10", () => {
    expect(questPrizeBands(LIVE_PRIZES)).toEqual([
      { label: "1", prize: 1200 },
      { label: "2", prize: 800 },
      { label: "3", prize: 500 },
      { label: "4", prize: 300 },
      { label: "5", prize: 200 },
    ]);
    expect(questPrizeBands(QUEST_GUIDE_SAMPLE_PRIZES)).toEqual([
      { label: "1", prize: 1500 },
      { label: "2", prize: 1000 },
      { label: "3", prize: 700 },
      { label: "4–5", prize: 400 },
      { label: "6–10", prize: 200 },
    ]);
    expect(questPrizeBands([])).toEqual([]);
  });

  it("page prizes > given the design preview > then the drawing's sample; given a real build > then only the quest's own list, never the sample", () => {
    expect(questGuidePrizes(true, null)).toBe(QUEST_GUIDE_SAMPLE_PRIZES);
    expect(questGuidePrizes(false, { endPath: "2026-10-31", prizes: LIVE_PRIZES, startPath: "2026-10-01" })).toEqual(LIVE_PRIZES);
    // No quest, or a quest without prizes: no prize is shown at all rather than an invented one.
    expect(questGuidePrizes(false, null)).toEqual([]);
    expect(questGuidePrizes(false, { endPath: "2026-10-31", startPath: "2026-10-01" })).toEqual([]);
  });

  it("numbers > given display text like '12th' or '1,250' > then the plain number comes back", () => {
    expect(readQuestNumber("12th")).toBe(12);
    expect(readQuestNumber("1,250")).toBe(1250);
    expect(readQuestNumber("-")).toBeNull();
  });

  it("my progress > given 1,250 against the leader's 2,100 > then the bar is 60% and 850 points remain", () => {
    expect(questGap(1250, 2100)).toEqual({ fraction: 1250 / 2100, gap: 850 });
  });

  it("sample tasks > given the preview build > then the drawing's seven tasks show, Shopee done, LINE last", () => {
    const tasks = questGuideSampleTasks();
    expect(tasks.map((task) => task.brand)).toEqual(["Shopee", "Lazada", "Lotus's", "Klook", "Trip.com", "Traveloka", "LINE"]);
    expect(tasks.map((task) => task.done)).toEqual([true, false, false, false, false, false, false]);
    expect(tasks.every((task) => task.points === 50 && task.once)).toBe(true);
    expect(tasks[6].action).toBe("addFriend");
  });

  it("real tasks > given a finished brand task from the server > then it shows done with its own points", () => {
    const task = questGuideTaskFromRow({
      current: 1, href: "/shop/abc", icon: "go", key: "k1", logoUri: "https://x/logo.png", points: "+80 Points", pointsValue: 80,
      progressLabel: "", state: "completed", stateLabel: "", target: 1, taskType: "brand_purchase", title: "Shop Lazada", unit: "purchase",
    } as QuestTaskRow);
    expect(task).toMatchObject({ action: "shop", done: true, href: "/shop/abc", logoUri: "https://x/logo.png", points: 80, title: "Shop Lazada" });
  });

  it("real tasks > given a referral task that is not done > then its button invites friends", () => {
    const task = questGuideTaskFromRow({
      current: 0, icon: "orbit", key: "k2", points: "+50", pointsValue: 50, progressLabel: "", state: "not_started", stateLabel: "",
      target: 1, taskType: "friend_referral", title: "Invite a friend", unit: "referral",
    } as QuestTaskRow);
    expect(task).toMatchObject({ action: "invite", done: false, points: 50 });
  });

  it("monthly chart > given four months > then the tallest is 120 high, the rest in proportion, the last is this round", () => {
    const bars = questMonthBars([640, 980, 1120, 1250]);
    expect(bars.map((bar) => bar.height)).toEqual([61, 94, 107, 120]);
    expect(bars.map((bar) => bar.current)).toEqual([false, false, false, true]);
  });

  it("monthly chart > given no points anywhere > then the bars stay flat instead of dividing by zero", () => {
    expect(questMonthBars([0, 0]).map((bar) => bar.height)).toEqual([0, 0]);
  });

  it("split bar > given 950 from shopping and 300 from tasks > then shopping is 76% of the bar", () => {
    expect(Math.round(questShopShare(950, 300) * 100)).toBe(76);
    expect(questShopShare(0, 0)).toBe(0);
  });

  it("avatar > given a shortened name > then its first letter, upper case", () => {
    expect(questAvatarLetter("sta...ter")).toBe("S");
    expect(questAvatarLetter("")).toBe("?");
  });
});
