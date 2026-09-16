import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: Quest History joins the locked sub-page layout.
 *
 * It was the worst-off page on the list. The others hand-rolled the frame; this one drew
 * no frame at all — no sheet, no title (the shell's quest branch never renders one), and
 * no way back. A member who tapped "History" on Quest could only leave through the bottom
 * nav, and nothing on screen said where they were.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerQuestScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");

/** The history half only — the Quest TAB shares this file and keeps its own shell. */
function historyScreenBlock(): string {
  const start = source.indexOf("function CustomerQuestHistoryScreen(");
  expect(start, "CustomerQuestHistoryScreen not found").toBeGreaterThan(-1);
  const end = source.indexOf("\nfunction ", start + 1);
  return source.slice(start, end === -1 ? undefined : end);
}

describe("Quest History — on the locked sub-page layout", () => {
  it("frame > renders ProfileSubPageFrame instead of a bare shell", () => {
    const block = historyScreenBlock();

    expect(block).toContain("<ProfileSubPageFrame");
    expect(block).not.toContain("<AccountPageShell");
  });

  it("back > goes to Quest, not Profile", () => {
    // The frame's default back link is /profile, which is where the other five pages are
    // reached from. This one is reached from the History link on Quest, so /profile would
    // drop the member somewhere they were never standing.
    const block = historyScreenBlock();

    expect(block).toContain("onBackPress=");
    expect(source).toMatch(/router\.replace\("\/quest"\)/);
  });

  it("nav > keeps the Quest tab lit rather than Profile", () => {
    // The frame defaults activeRouteId to "profile". Without an explicit one, a member
    // standing on Quest History would see Profile highlighted — a wrong answer, not a
    // cosmetic one.
    expect(historyScreenBlock()).toContain('activeRouteId="quest"');
  });

  it("title > the page finally names itself", () => {
    // `title` was already passed to the shell, but the shell's QUEST branch renders no
    // title at all — so it has never appeared. The frame's back bar draws it.
    //
    // The words are the PROFILE MENU LABEL for this route (owner rule
    // 2026-09-16), not a name of the page's own — see
    // profile-menu-headline-parity.
    expect(historyScreenBlock()).toMatch(
      /title=\{tc\("GoGoQuest History"\)\}/,
    );
  });

  it("rhythm > takes the locked 24 rather than its own 32", () => {
    // `historyView` was a wrapper View carrying `gap: spacing.xl` (32) while every page on
    // the frame uses 24. Both the style and the View are gone: the sections are direct
    // children of the frame now, so they take its spacing rather than restating one.
    expect(source).not.toContain("historyView");

    const start = source.indexOf("function QuestHistoryView(");
    const end = source.indexOf("\nfunction ", start + 1);
    const view = source.slice(start, end === -1 ? undefined : end);

    // A fragment, so nothing sits between the frame and the sections to swallow the gap.
    expect(view).toMatch(/return \([\s\S]{0,400}<>/);
    expect(view).toContain("<QuestHistoryLeaderboard />");
  });

  it("quest tab > is untouched by any of this", () => {
    // The Quest TAB shares this file and is NOT a sub-page: it owns a bottom-nav tab, has
    // no back destination, and keeps its pull-to-refresh and fluid tablet width.
    const start = source.indexOf("function CustomerQuestMainScreen(");
    const end = source.indexOf("\nfunction ", start + 1);
    const main = source.slice(start, end === -1 ? undefined : end);

    expect(main).toContain("<AccountPageShell");
    expect(main).toContain("onRefresh={refreshQuest}");
    expect(main).toContain('tabletContentMode="fluid"');
    expect(main).not.toContain("ProfileSubPageFrame");
  });
});
