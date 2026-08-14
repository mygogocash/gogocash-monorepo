import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  mapMyQuestRank,
  mapQuestLeaderboardRows,
  resolveQuestRankProgress,
} from "@mobile/quest/questRankMapper";

/*
 * Founder call 2026-08-14: the My Rank card becomes "rank leads, with a target" — one big
 * position, the points beside it, and a gradient bar showing the distance to the place
 * above. The old card was two equal numbers plus a "View Points" tap hiding a two-number
 * sum; nothing on it said how the member was doing or what to do next.
 *
 * THE RISK THIS SUITE EXISTS FOR: "30 points to reach 5th" is a claim about someone else's
 * score. Every path that cannot prove it must say nothing at all rather than estimate.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const source = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerQuestScreen.tsx"),
  "utf8",
);
// Line comments FIRST — this file has `/point/*` inside one, and a block-comment regex run
// first swallows 115 lines of real code behind it.
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

function styleBody(name: string): string {
  const match = source.match(new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`));
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2];
}

const leaderboard = (points: readonly number[]) =>
  mapQuestLeaderboardRows(
    points.map((point, index) => ({
      user_id: `u${index + 1}`,
      username: `Shopper ${index + 1}`,
      point,
    })),
  );

describe("numbers survive the mapper", () => {
  it("my rank > carries the numeric rank and points, not just the formatted text", () => {
    // `formatCount` groups thousands ("1,250"), so reading the number back off the display
    // string would break on the first four-figure score.
    const mine = mapMyQuestRank({ rank: 6, point: 245 });

    expect(mine).toMatchObject({ rank: 6, points: 245, rankValue: "6th" });
  });

  it("leaderboard rows > carry a numeric amount beside the display string", () => {
    const rows = leaderboard([860, 275, 245]);

    expect(rows[0]).toMatchObject({ points: "860", pointsAmount: 860 });
  });
});

describe("resolveQuestRankProgress", () => {
  it("given a place above > then it reports the real gap and who it closes on", () => {
    // 5th holds 275, I hold 245.
    const progress = resolveQuestRankProgress(
      { rank: 6, points: 245 },
      leaderboard([860, 590, 545, 395, 275, 245, 160]),
    );

    expect(progress).toEqual({
      kind: "chasing",
      gap: 30,
      nextRankLabel: "5th",
      progress: 245 / 275,
    });
  });

  it("given first place > then there is nothing to chase and it says so", () => {
    const progress = resolveQuestRankProgress(
      { rank: 1, points: 860 },
      leaderboard([860, 590]),
    );

    expect(progress).toEqual({ kind: "leading" });
  });

  it("given no leaderboard > then it reports nothing rather than estimating", () => {
    // The card renders no bar and no sentence in this case. An invented gap is a claim
    // about another member's score that nothing on the device can support.
    expect(resolveQuestRankProgress({ rank: 6, points: 245 }, [])).toBeNull();
  });

  it("given a leaderboard too short to contain the place above > then null", () => {
    // Rank 6 with only three rows fetched: the row above is simply not here.
    expect(
      resolveQuestRankProgress({ rank: 6, points: 245 }, leaderboard([860, 590, 545])),
    ).toBeNull();
  });

  it("given the member is unranked > then null", () => {
    expect(resolveQuestRankProgress(null, leaderboard([860, 590]))).toBeNull();
  });

  it("given the place above somehow scores less > then null rather than a negative gap", () => {
    // Defensive: a mis-sorted payload must not render "-40 points to reach 5th".
    const progress = resolveQuestRankProgress(
      { rank: 2, points: 300 },
      leaderboard([260, 300]),
    );

    expect(progress).toBeNull();
  });
});

describe("the card itself", () => {
  it("shows the position first, with the points beside it", () => {
    expect(code).toContain("styles.myRankHeadline");
    expect(styleBody("myRankHeadline")).toContain("fontSize: 40");
  });

  it("gradient > runs along the bar AND washes the card (founder picked B)", () => {
    expect(code).toContain("LinearGradient");
    expect(code).toContain("QUEST_RANK_BAR_GRADIENT_ID");
    expect(code).toContain("QUEST_RANK_CARD_GRADIENT_ID");
  });

  it("gradient > uses react-native-svg, the only gradient this app has", () => {
    // There is no expo-linear-gradient in package.json; every other gradient here
    // (GoGoPassMark, ShortcutCard, QuestCoinIcon) is svg.
    expect(source).toContain('from "react-native-svg"');
  });

  it("breakdown > is a dot legend on the card, not a tap-to-expand panel", () => {
    expect(code).toContain("styles.myRankLegendDot");
    // The expander and everything it needed are gone.
    expect(code).not.toContain("viewPointsButton");
    expect(code).not.toContain("viewPointsText");
    expect(code).not.toContain("myRankBreakdownPlus");
  });

  it("bar > is only drawn when there is a gap to draw", () => {
    // Guards the honest-empty path at the render site, not just in the resolver.
    expect(code).toMatch(/progress\s*(\?|&&)/);
  });
});
