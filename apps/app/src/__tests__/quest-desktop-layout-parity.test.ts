import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

import { describe, expect, it } from "vitest";
import { readCustomerQuestSources } from "../test-support/customerQuestSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

// Collapse all whitespace runs so JSX-structure assertions are indentation-agnostic.
function normalizeSource(source: string) {
  return source.replace(/\s+/g, " ");
}

// Desktop quest layout parity (regression guard).
//
// Prod reference: homepage gutters + top gap; full-width hero; then equal
// columns with a 96px gap — sub banner + tasks | tips + leaderboard.
describe("Quest desktop two-column layout parity", () => {
  const questScreen = readCustomerQuestSources(mobileRoot);
  const shellFile = readMobileFile("src/components/AccountPageShell.tsx");
  const designFile = readMobileFile("src/design/webDesignParity.ts");
  const normalized = normalizeSource(questScreen);

  it("desktop quest shell > given homepage gutters > then Quest aligns to the navbar/home frame", () => {
    expect(shellFile).toContain('activeRouteId === "quest"');
    expect(shellFile).toContain("alignToHomepageShell");
    expect(shellFile).toContain("desktopHomeTopGap");
    expect(shellFile).toContain("desktopHomeStackGap");
    expect(questScreen).toContain("getAccountShellFrameMetrics");
    expect(questScreen).toContain("alignToNavbarShell: isDesktop");
  });

  it("desktop quest > given prod content order > then hero is full-width and columns are sub+tasks | tips+leaderboard", () => {
    expect(normalized).toContain("source={questMedia.hero}");
    expect(normalized).toContain(
      "{isDesktop ? ( // 2. Equal columns @ 96px gap: sub banner + tasks | tips + leaderboard. <View style={[styles.questGrid, styles.questGridDesktop]}>",
    );
    expect(normalized).toContain(
      '<View style={[styles.questColumn, styles.questColumnPrimary]}> <Image alt={tc("GoGoQuest how to earn illustration")}',
    );
    expect(normalized).toContain(
      "<QuestTaskPanel questId={questId} /> </View>",
    );
    expect(normalized).toContain(
      "<QuestLeaderboardPanel liveRefreshActive={liveRefreshActive} mediaColumnWidth={columnWidth} promoSource={questMedia.promo} questId={questId} scrollable />",
    );
    expect(questScreen).toContain("resolveQuestMediaSources");
    expect(questScreen).toContain("HOME_TOP_BRANDS_HREF");
    expect(questScreen).not.toContain("hidePromo");
  });

  it("quest hero > given admin-uploaded art > then it contains inside the slot ratio instead of cover-cropping", () => {
    expect(questScreen).toMatch(
      /alt=\{tc\("GoGoQuest bonus banner"\)\}[\s\S]{0,80}resizeMode="contain"/,
    );
    expect(questScreen).toContain(
      "const heroHeight = contentWidth / questMediaAspectRatio(\"hero\")",
    );
    expect(questScreen).toContain("style={[styles.heroBanner, { height: heroHeight }]}");
  });

  it("quest sub banner > given admin-uploaded art > then it sizes to the picture instead of cover-cropping", () => {
    // The how-to-earn card was the last surface still forcing artwork into the
    // 1216×930 registry box with `resizeMode="cover"`, which trimmed anything
    // drawn taller and said nothing. It now measures the image, exactly as the
    // promo card does.
    expect(questScreen).toContain(
      "const howToEarnRatio = useMeasuredImageRatio(questMedia.howToEarn)",
    );
    expect(questScreen).toContain("questMediaAspectRatio(\"howToEarn\")");
    expect(questScreen).not.toMatch(
      /alt=\{tc\("GoGoQuest how to earn illustration"\)\}[\s\S]{0,240}resizeMode="cover"/,
    );
  });

  it("quest desktop columns > given equal width split > then gap is 96px and columns can shrink (minWidth:0)", () => {
    expect(questScreen).toContain("QUEST_DESKTOP_COLUMN_GAP = 96");
    expect(questScreen).toContain("QUEST_DESKTOP_PRIMARY_FLEX = 1");
    expect(questScreen).toContain("QUEST_DESKTOP_RAIL_FLEX = 1");
    const gridDesktop = questScreen.match(/questGridDesktop:\s*\{([^}]*)\}/);
    expect(gridDesktop?.[1] ?? "").toContain("gap: QUEST_DESKTOP_COLUMN_GAP");
    const column = questScreen.match(/questColumn:\s*\{([^}]*)\}/);
    expect(column?.[1] ?? "").toContain("minWidth: 0");
  });

  it("desktop quest > given two-column layout > then the How to score / Task / Leaderboard tab strip is not rendered", () => {
    // Asserts the desktop gate and that it wraps the tab strip specifically, while
    // tolerating props on that View — pinning the exact prop list made this fail on
    // an accessibilityRole addition that changed nothing about the gate.
    // 2026-08-12: the quest strip is the owner's segmented control again (see
    // quest-tab-segmented.test.ts), rendered inline as a tablist View.
    expect(normalized).toMatch(/\{isDesktop \? null : \( <View accessibilityRole="tablist"/);
  });

  it("mobile quest tabs > given the mock layout > then How to score is sub-only and Task owns the list", () => {
    // Mobile how-to tab ends at the sub banner (no nested task panel).
    // Matched structurally rather than character-for-character: the previous
    // exact-string form broke on an explanatory comment inside the JSX, which
    // changes nothing about the layout this test exists to guard.
    expect(normalized).toMatch(
      /\{activeTab === "how-to-win" \? \( <View style=\{styles\.questColumn\}> <Image alt=\{tc\("GoGoQuest how to earn illustration"\)\}[\s\S]{0,240}source=\{questMedia\.howToEarn\} style=\{\[styles\.howToEarnImage, \{ height: howToEarnHeight \}\]\} \/> <\/View> \) : null\}/,
    );
    expect(normalized).toContain(
      '{activeTab === "tasks" ? ( <View style={styles.questColumn}> <QuestTaskPanel questId={questId} />',
    );
    expect(normalized).toContain(
      '{activeTab === "leaderboard" ? ( <QuestLeaderboardPanel liveRefreshActive={liveRefreshActive} mediaColumnWidth={contentWidth} promoSource={questMedia.promo} questId={questId} scrollable />',
    );
    expect(designFile).toContain('label: "How to score!"');
    expect(designFile).toContain('label: "Task"');
  });

  it("desktop leaderboard > given many participants > then trophies stop after top 5 and the fixture lists ~20 ranks", () => {
    expect(normalized).toContain("QUEST_TROPHY_REWARD_TOP_N");
    expect(normalized).toContain("rankListScroll");
    expect(normalized).toContain("QUEST_LEADERBOARD_SCROLL_VISIBLE_ROWS = 10");
    expect(questScreen).not.toContain("quest-rank/rank6_10.png");
    expect(questScreen).not.toContain("questRank6to10");
    const rowCount = (designFile.match(/rank:\s*\d+/g) ?? []).length;
    expect(rowCount).toBeGreaterThanOrEqual(20);
  });

  // #1336 narrowed this contract to ROW GEOMETRY only. It used to also pin
  // taskTitle / taskName / taskPointsText to `fontSize: 20` in the name of
  // "type match" with rank rows — which is precisely the flat, hierarchy-free
  // sizing reported as a bug: header, task title and points pill were all 18pt,
  // so the repeated dark task rows out-shouted the header.
  //
  // The task list's typography ladder (header > task title > points pill) is
  // now owned by `typography-parity.test.ts`. Do not re-pin font sizes here —
  // rank rows and task rows share row metrics, not a type scale.
  /*
   * This used to pin task rows and rank rows to ONE size. That pairing ended on
   * 2026-08-14: the founder resized the LEADERBOARD only ("way too big" at 72pt) and left
   * the task list alone. The two live on different tabs of the quest page, so they are
   * never seen beside each other and never had to match — the rule was convenience, and
   * keeping it would have blocked a change to one list on behalf of the other.
   *
   * The task list's own metrics stay pinned here. The leaderboard's live in
   * `quest-rank-row-variants`, which owns both of its variants.
   */
  it("quest task list > keeps its own row metrics after the leaderboard resize", () => {
    const row = questScreen.match(/taskRow:\s*\{([^}]*)\}/)?.[1] ?? "";
    const logo = questScreen.match(/taskLogo:\s*\{([^}]*)\}/)?.[1] ?? "";
    const pill = questScreen.match(/taskPointsPill:\s*\{([^}]*)\}/)?.[1] ?? "";

    expect(row).toContain("minHeight: 72");
    expect(logo).toMatch(/height:\s*46/);
    expect(logo).toMatch(/width:\s*46/);
    expect(pill).toContain("minHeight: 32");
    expect(pill).toContain("borderWidth: 1");
    expect(pill).toContain("primarySoft");
    expect(normalized).toContain("const label = points.trim();");
    expect(normalized).not.toContain(
      'const label = points.replace(/\\s*Points\\b/i, "").trim();',
    );
    expect(normalized).toContain("accessibilityLabel={points}");
  });
});
