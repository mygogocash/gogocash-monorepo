import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

import { describe, expect, it } from "vitest";

import { webQuestHistory } from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

// Quest History parity: /quest/history renders <CustomerQuestScreen history />. The dedicated
// history view mirrors the web GogoquestHistory.tsx — hero + plan card, "this round" campaign card
// (live window + my-rank), monthly bars from get-my-point-sum-all-month, honest empty rewards,
// leaderboard + period picker. Copy is the EXACT web next-intl gogoquestHistory* English values.
describe("Quest History parity", () => {
  it("quest history fixture > given the web gogoquestHistory copy > then the mobile fixture matches it verbatim", () => {
    expect(webQuestHistory).toMatchObject({
      heroKicker: "GoGoQuest",
      heroTitle:
        "See your points, rewards, and how you rank—then plan your next shop.",
      pageIntro:
        "Earn quest points when you shop through GoGoCash during an active round. Here you can check your score, look back month by month, see bonuses you unlocked, and peek at the leaderboard. Use it to decide when to shop next and which tasks or stores to hit.",
      planTitle: "Plan your next round",
      planSteps: [
        "Open Quest to see time-limited tasks and stores that give extra points.",
        "Start from GoGoCash, then complete checkout at the partner store so your order counts.",
        "Check this page again to watch your points grow and grab bonuses when you qualify.",
      ],
      viewQuestHubShort: "Quest",
      planCtaBrowseShort: "Stores",
      currentCampaign: "This quest round",
      roundShopHint:
        "These are the dates when eligible shopping and tasks can add to your quest score.",
      periodLabel: "Shop & earn during",
      periodPending:
        "The next quest round is not open yet. We will show the dates here when it starts.",
      yourScoreLabel: "Your quest points",
      signInHint: "Sign in to see your quest points and history.",
      scoreFootnote: "From this round only. Older months are listed below.",
      monthlySection: "Your points by month",
      monthlySectionHint:
        "Taller bars mean a stronger month—use it to spot when you shopped most.",
      emptyMonthly:
        "Once you earn quest points, you will see each month here with a simple bar so you can compare at a glance.",
      emptyMonthlyNudge:
        "No points yet this round—open Quest, pick a task, and shop through GoGoCash so your next month shows up here.",
      pointsSuffix: "pts",
      rewardsSection: "Bonuses you earned",
      rewardsSectionHint:
        "Extra points or perks unlocked from quests—great to review before the next round.",
      emptyRewards:
        "No bonuses yet—complete quest tasks during a round to unlock extra points and perks.",
      emptyRewardsNudge:
        "Bonuses unlock when you finish quest tasks—head to Quest and start one now.",
      emptyNudgeCta: "Open Quest",
    });
  });

  it("quest screen > given the history route > then it renders a dedicated QuestHistoryView from the fixture", () => {
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");

    // history branch renders the dedicated view (not just the leaderboard tab)
    expect(questScreen).toContain("QuestHistoryView");
    expect(questScreen).toContain("webQuestHistory");
    expect(questScreen).toContain("if (history)");
    expect(questScreen).toContain("<QuestHistoryView />");

    // each minimal-slice section is surfaced via the fixture.
    //
    // #1345 removed the green intro hero — heroKicker / heroTitle / pageIntro
    // and the "Plan your next round" card (planTitle / planSteps). Those
    // assertions used to live here and are deliberately gone: the copy was
    // accurate but it turned a quick status screen into an instruction page.
    // Do not restore them; the quest hub already carries that explainer.
    expect(questScreen).not.toContain("webQuestHistory.heroTitle");
    expect(questScreen).not.toContain("webQuestHistory.planSteps");
    /*
     * #1417 removed the "This quest round" section that #1345 had promoted. It
     * restated the period and score the leaderboard already shows for its own
     * round option, so the page told a member the same thing twice before
     * reaching the ranking they opened it for. The leaderboard now leads, and it
     * carries the days-left badge that was the section's only unique content.
     */
    expect(questScreen).not.toContain("webQuestHistory.currentCampaign");
    expect(questScreen).not.toContain("webQuestHistory.yourScoreLabel");
    expect(questScreen).not.toContain("webQuestHistory.roundShopHint");
    expect(questScreen).toContain("webQuestHistory.monthlySection");
    expect(questScreen).toContain("webQuestHistory.rewardsSection");
  });

  /*
   * #1417 — ranking leads the history view.
   *
   * Asserted by ORDER, because presence alone passed before this change too:
   * the leaderboard was always rendered, just last, under a section that
   * restated what it already showed. Position is the whole fix, so position is
   * what has to be pinned.
   */
  it("quest history > then the leaderboard leads, above monthly points and bonuses", () => {
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    const leaderboard = questScreen.indexOf("<QuestHistoryLeaderboard />");
    const monthly = questScreen.indexOf("webQuestHistory.monthlySection");
    const rewards = questScreen.indexOf("webQuestHistory.rewardsSection");

    expect(leaderboard).toBeGreaterThan(-1);
    expect(leaderboard).toBeLessThan(monthly);
    expect(monthly).toBeLessThan(rewards);
  });

  /*
   * The days-left badge was the only content unique to the deleted round card,
   * so it moved into the leaderboard heading rather than being dropped.
   */
  it("quest history > then the round's days-left badge survives in the leaderboard heading", () => {
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    expect(questScreen).toContain("historyLeaderboardHeading");
    expect(questScreen).toContain("roundDaysLeft");
    expect(questScreen).toContain("styles.historyDaysLeftBadge");
  });

  it("quest history > given the desktop sub-page > then it adds the leaderboard section without fabricated insight", () => {
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    // Fabricated month-over-month % insight is deleted — no mock percentage card.
    expect(questScreen).not.toContain("QuestHistoryInsight");
    expect(questScreen).not.toContain("A quick read on your months");
    expect(questScreen).not.toContain("<QuestHistoryInsight />");
    // "How shoppers rank" leaderboard with the period picker + reusable ranking table
    expect(questScreen).toContain("QuestHistoryLeaderboard");
    expect(questScreen).toContain("How shoppers rank");
    expect(questScreen).toContain("Which period do you want to see?");
    expect(questScreen).toContain("QuestRankRows");
    expect(questScreen).toContain("<QuestHistoryLeaderboard />");
    // Per-rank trophy icons use the web rank PNGs (rank1..5 + rank6_10), not a tinted flat icon.
    expect(questScreen).toContain("quest-rank/rank1.png");
    expect(questScreen).toContain("rankTrophyImages");
    expect(questScreen).not.toContain("rankTrophyTints");
  });

  it("quest history > given live data wiring > then campaign/monthly/rewards never use QUEST_HISTORY_MOCK", () => {
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    expect(questScreen).not.toContain("QUEST_HISTORY_MOCK");
    expect(questScreen).not.toContain("March 1 – March 31, 2026");
    expect(questScreen).not.toContain("March top-10 bonus");
    // Round period/score still come from the live window + my-rank hooks — but
    // since #1417 only the leaderboard reads them, so there is one source for
    // the round instead of two components fetching and formatting it apart.
    expect(questScreen).toContain("useQuestWindow()");
    expect(questScreen).toContain("useMyQuestRank(");
    expect(questScreen).toContain("formatQuestDaysLeft");
    // periodPending / scoreFootnote went with the removed round card; signInHint
    // stays because the monthly section still has a signed-out state.
    expect(questScreen).not.toContain("webQuestHistory.periodPending");
    expect(questScreen).not.toContain("webQuestHistory.scoreFootnote");
    expect(questScreen).toContain("webQuestHistory.signInHint");
    // Monthly bars from get-my-point-sum-all-month; empty when there is nothing real.
    expect(questScreen).toContain("useMyQuestPointSumMonths");
    expect(questScreen).toContain("webQuestHistory.emptyMonthly");
    expect(questScreen).toContain("historyMonthlyBarFill");
    // No closed-quest rewards API yet — honest empty, never fabricated THB/points rows.
    expect(questScreen).toContain("webQuestHistory.emptyRewards");
    expect(questScreen).toContain("quest-history-empty-state-v1");
    expect(questScreen).toContain("emptyMonthlyNudge");
    expect(questScreen).toContain('href: "/quest"');
    expect(questScreen).not.toContain("QUEST_HISTORY_LEADERBOARD");
    expect(questScreen).not.toContain("QUEST_HISTORY_MY_RANK");
    expect(questScreen).not.toContain("Demo Shopper");
  });

  it("quest history > leaderboard shows live period rows + per-row View player dialog", () => {
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    // Per-row "View" opens the player summary dialog.
    expect(questScreen).toContain("QuestPlayerSummaryDialog");
    expect(questScreen).toContain("Player quest summary");
    expect(questScreen).toContain("truncateQuestName");
    // Only the top 10 ranks are listed, and the point coin matches the web (bath.svg port).
    expect(questScreen).toContain("QUEST_HISTORY_RANK_ROW_LIMIT = 10");
    expect(questScreen).toContain("leaderboard.rows.slice(");
    expect(questScreen).toContain("QUEST_HISTORY_RANK_ROW_LIMIT");
    expect(questScreen).toContain("QuestCoinIcon");
  });

  it("quest history > given the period picker > then the selected period drives the API window, not just the label", () => {
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");
    // Regression guard for the reported bug: picking "March 2026"/"February 2026" left the rank,
    // points, and rows unchanged because the chips were hardcoded strings and the ranking came
    // from a static constant. The picker must derive real windows and feed them to the hooks.
    expect(questScreen).toContain("questHistoryPeriodOptions(");
    expect(questScreen).toContain(
      "useQuestLeaderboard(selectedPeriod.window, {",
    );
    expect(questScreen).toContain("useMyQuestRank(selectedPeriod.window, {");
    expect(questScreen).not.toContain(
      "active: liveRefreshActive && selectedIsCurrentRound",
    );
    // No hardcoded month chips and no hardcoded "This round" date range in the picker.
    expect(questScreen).not.toContain("QUEST_HISTORY_LEADERBOARD_PERIODS");
    expect(questScreen).not.toContain(
      'period: selectedPeriod === "This round"',
    );
    // An empty period states that it is empty rather than falling through to other rows.
    expect(questScreen).toContain("No ranking recorded for this period.");
  });
});
