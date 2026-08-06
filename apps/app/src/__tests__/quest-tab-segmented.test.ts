import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const quest = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerQuestScreen.tsx"),
  "utf8",
);

function styleBlock(key: string): string {
  const match = quest.match(new RegExp(`\\n\\s*${key}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`, "m"));
  if (!match) throw new Error(`style "${key}" not found`);
  return match[1];
}

/**
 * Owner-approved 2026-08-06, after four rounds of preview.
 *
 * The strip was folder tabs with a 10px gap, so the container hairline showed
 * through the gaps and the active tab's 2px underline was a floating segment
 * rather than a continuous edge. Active state carried THREE signals at once —
 * background, underline and colour — on top of which every tab was an equal third,
 * so "Task" (25pt of text) got the same room as "How to score!" (77pt).
 *
 * Now a segmented control. One active signal: the filled segment. Widths follow the
 * owner's rule rather than thirds:
 *
 *   selected  -> its own content width, never clipped
 *   Task      -> its own content width, never clipped, in every state
 *   the other -> takes whatever is left, and clips only if that is not enough
 *
 * Expressed with flex, NOT measured pixels. An earlier preview hardcoded widths
 * measured in DM Sans and clipped the wrong tabs when rendered in another font;
 * letting the layout engine measure removes that class of bug, and with it the
 * onLayout pass and its first-frame flicker.
 */
describe("quest tab strip is a segmented control", () => {
  it("track > given the strip > then it is a rounded track, not a folder baseline", () => {
    const strip = styleBlock("tabStrip");

    expect(strip).toMatch(/backgroundColor: colors\.fieldMuted/);
    expect(strip).toMatch(/borderRadius/);
    // The hairline existed for the folder metaphor; the track replaces it.
    expect(strip).not.toMatch(/borderBottomWidth/);
  });

  it("segment > given any tab > then the folder radius is gone", () => {
    const button = styleBlock("tabButton");

    expect(button).not.toMatch(/borderTopLeftRadius/);
    expect(button).not.toMatch(/borderTopRightRadius/);
    expect(button).toMatch(/borderRadius/);
  });

  it("active > given the selected tab > then the fill is the ONLY structural signal", () => {
    const active = styleBlock("tabButtonActive");

    expect(active).toMatch(/backgroundColor: colors\.card/);
    // No underline: with a filled segment it would be a third cue for one state.
    expect(active).not.toMatch(/borderBottomWidth/);
    expect(active).not.toMatch(/borderBottomColor/);
  });

  /**
   * The two rules that must never break. `tabSegmentFixed` is applied to the
   * selected tab and to Task; it must not shrink and must not clip.
   */
  it("width > given the selected tab or Task > then it cannot shrink or clip", () => {
    const fixed = styleBlock("tabSegmentFixed");

    expect(fixed).toMatch(/flexGrow: 0/);
    expect(fixed).toMatch(/flexShrink: 0/);
  });

  it("width > given the remaining tab > then it absorbs the leftover and may clip", () => {
    const flexible = styleBlock("tabSegmentFlexible");

    expect(flexible).toMatch(/flexGrow: 1/);
    expect(flexible).toMatch(/flexShrink: 1/);
    // Without minWidth 0 a flex child refuses to shrink below its content.
    expect(flexible).toMatch(/minWidth: 0/);
  });

  it("width > given the render > then the fixed style is chosen by selection OR Task", () => {
    // The rule itself, not just the presence of the styles: Task is pinned by id so
    // translating or renaming its label cannot silently unpin the anchor.
    expect(quest).toMatch(/active \|\| tab\.id === QUEST_TASK_TAB_ID/);
    expect(quest).toMatch(/QUEST_TASK_TAB_ID: QuestTabId = "tasks"/);
    expect(quest).toMatch(/keepsFullLabel[\s\S]{0,80}tabSegmentFixed/);
    expect(quest).toMatch(/tabSegmentFlexible/);
  });

  it("labels > given any tab > then a label can clip but never wrap", () => {
    // Applied to all three: only the flexible tab can actually run out of room, but
    // single-line is what stops a long label changing the row height.
    expect(quest).toMatch(/ellipsizeMode="tail"/);
    expect(quest).toMatch(/numberOfLines=\{1\}/);
  });

  /**
   * The two fixed tabs cannot shrink, so without a cap a large OS text size pushes
   * the third tab off-screen and out of reach. The app sets no font-scaling policy
   * anywhere, so the cap has to be explicit here.
   */
  it("labels > given a large OS text size > then scaling is capped so no tab is pushed off-screen", () => {
    expect(quest).toMatch(/maxFontSizeMultiplier=\{QUEST_TAB_MAX_FONT_SCALE\}/);

    const cap = Number(quest.match(/QUEST_TAB_MAX_FONT_SCALE = ([\d.]+)/)?.[1] ?? 0);
    expect(cap).toBeGreaterThan(1);
    expect(cap).toBeLessThanOrEqual(2);
  });

  /**
   * Measured null on all three tabs on web before this was added. react-native-web
   * does not derive aria-selected from accessibilityState, and role="tab" without
   * aria-selected leaves a screen reader unable to name the current tab — the same
   * gap the consent rows hit with aria-checked.
   */
  it("a11y > given the tab role > then aria-selected is set explicitly, not just via accessibilityState", () => {
    expect(quest).toMatch(/accessibilityRole="tab"/);
    expect(quest).toMatch(/aria-selected=\{active\}/);
    expect(quest).toMatch(/accessibilityRole="tablist"/);
  });

  it("icons > given each tab > then it carries its own icon inline with the label", () => {
    expect(quest).toMatch(/CircleHelp|HelpCircle/);
    expect(quest).toMatch(/ClipboardText/);
    expect(quest).toMatch(/Trophy/);
  });

  it("tap target > given the segment is the pressable > then it clears 44pt itself", () => {
    // The track's padding sits outside the pressable, so it cannot be counted
    // toward the target — the minimum has to be on the segment.
    const segMin = Number(styleBlock("tabButton").match(/minHeight:\s*(\d+)/)?.[1] ?? 0);

    expect(segMin).toBeGreaterThanOrEqual(44);
  });
});
