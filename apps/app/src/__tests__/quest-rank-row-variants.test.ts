import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCustomerQuestSources } from "../test-support/customerQuestSource";

/*
 * Founder call 2026-08-14: the leaderboard row was "way too big" at 72pt, and the two
 * pages that draw it want different answers.
 *
 * - GoGoQuest (the Leaderboard tab) takes design C: one compact line, 52pt. WITHOUT the
 *   chevron — those rows open nothing today, and an arrow pointing at nothing reads as a
 *   broken control rather than a missing feature.
 * - Quest History takes design D: two lines, 64pt. Its rows DO open the player dialog, so
 *   it keeps a chevron and drops the separate "View" button.
 *
 * Both gain a numbered rank badge. That is not cosmetic: trophy art exists for places 1-5
 * and every later place rendered a 44x48 EMPTY SPACER, so a member could not tell 6th from
 * 10th. The badge is on every row; the trophy sits beside it for the places that earn one.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const source = readCustomerQuestSources(mobileRoot);
/**
 * Comments stripped, for the assertions that say a thing is GONE.
 *
 * LINE comments first, then block comments — that order is load-bearing. This file has
 * `// ... the shared /point/* API` in a line comment, and a block-comment regex run first
 * treats that `/*` as an opening delimiter and swallows the next 115 lines of real code,
 * so an assertion about that code silently passes against an empty string.
 */
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

function styleBody(name: string): string {
  const match = source.match(new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`));
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2];
}

describe("Quest leaderboard row — two variants", () => {
  it("compact (C) > the GoGoQuest row is 52pt, not 72", () => {
    expect(styleBody("rankRow")).toContain("minHeight: 52");
    expect(styleBody("rankAvatarImage")).toContain("height: 34");
    expect(styleBody("rankName")).toContain("fontSize: 17");
  });

  it("stacked (D) > the Quest History row is 64pt with the name on its own line", () => {
    expect(styleBody("rankRowStacked")).toContain("minHeight: 64");
    // The name is a block of its own, so it takes the full width and cannot truncate the
    // way a five-across single line did.
    expect(styleBody("rankStackedBody")).toContain("flex: 1");
  });

  it("both > every place gets a number, so 6th reads as 6th", () => {
    expect(code).toContain("function RankBadge(");
    // Not gated on the trophy count — that is the bug this replaces.
    expect(code).toMatch(/function RankBadge\([\s\S]{0,400}\{rank\}/);
    expect(styleBody("rankBadge")).toContain("borderRadius: radii.chip");
  });

  it("trophies > still the top FIVE, not the three the preview sketched", () => {
    // The live app has rank1..rank5 art. Dropping two would be a change nobody asked for.
    expect(code).toContain("QUEST_TROPHY_REWARD_TOP_N");
    expect(code).toMatch(/questRank5/);
    // The empty 44x48 spacer is gone — the badge occupies that slot now.
    expect(code).not.toContain("rankTrophySpacer");
  });

  it("GoGoQuest > renders the compact variant and NO chevron", () => {
    // Founder call: these rows open nothing, so they get the size but not the affordance.
    const start = code.indexOf("const rankList =");
    const call = code.slice(start, start + 200);

    expect(call).toContain('variant="compact"');
    expect(call).not.toContain("onView");
  });

  it("GoGoQuest > the compact variant draws no chevron at all", () => {
    // Guarding the COMPONENT, not just the call site: a chevron rendered unconditionally
    // would appear on the quest page however it is invoked.
    //
    // Structural rather than "within N characters of the ternary" — a distance rule breaks
    // the moment either branch grows a line, which says nothing about correctness.
    // Bounded by the next top-level function, wherever QuestRankRows lives.
    const start = code.indexOf("function QuestRankRows(");
    const next = code.slice(start + 1).search(/\n(export )?function /);
    const fn = code.slice(start, next === -1 ? undefined : start + 1 + next);
    const ternary = fn.indexOf("stacked ? (");
    const elseBranch = fn.indexOf(") : (", ternary);

    expect(ternary).toBeGreaterThan(-1);
    expect(elseBranch).toBeGreaterThan(ternary);
    // Stacked branch has it, compact branch does not.
    expect(fn.slice(ternary, elseBranch)).toContain("ChevronRightIcon");
    expect(fn.slice(elseBranch)).not.toContain("ChevronRightIcon");
  });

  it("Quest History > renders the stacked variant, keeps the row action", () => {
    // Both pages mount <QuestRankRows>; this is the SECOND one. Anchored on the variant
    // rather than on call order, so adding a third caller cannot silently retarget it.
    const marker = code.indexOf('variant="stacked"');
    expect(marker).toBeGreaterThan(-1);
    const call = code.slice(code.lastIndexOf("<QuestRankRows", marker), marker);

    // The dialog is what the row opens; losing it would trade a size fix for a feature.
    expect(call).toContain("onView=");
    expect(code).toContain("setViewPlayer(");
    expect(code).toContain("QuestPlayerSummaryDialog");
  });

  it("Quest History > the separate View button is gone, replaced by the row itself", () => {
    // Design D: the whole row is the control, so the 36pt button beside it is redundant.
    expect(code).not.toContain("rankViewButton");
    expect(code).not.toContain("rankViewText");
  });
});

/*
 * The Task list keeps 72pt.
 *
 * `quest-desktop-layout-parity` used to pin task rows and rank rows to ONE size. That
 * pairing ends here: the founder resized the leaderboard and not the task list, and the
 * two live on different tabs, so they are never seen side by side. Recorded as a decision
 * rather than left as a silent divergence.
 */
describe("Quest task list — deliberately unchanged", () => {
  it("task rows keep the 72pt height the leaderboard just left", () => {
    expect(styleBody("taskRow")).toContain("minHeight: 72");
    expect(styleBody("taskLogo")).toContain("height: 46");
  });
});
