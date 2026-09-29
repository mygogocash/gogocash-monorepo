import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { darkColors, lightColors, pickThemed } from "@mobile/theme/colorPalettes";
import { readCustomerQuestSources } from "../test-support/customerQuestSource";

const quest = readCustomerQuestSources(
  resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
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

  it("active > given the selected tab > then it is a filled outlined pill, not an underline", () => {
    const active = styleBlock("tabButtonActive");

    expect(active).toMatch(/backgroundColor: colors\.card/);
    expect(active).toMatch(/borderColor: pickThemed/);
    // No underline: the outline already closes the shape, and a floating 2px dash
    // under one segment of a gapped row was the original complaint.
    expect(active).not.toMatch(/borderBottomWidth/);
    expect(active).not.toMatch(/borderBottomColor/);
  });

  it("active > given the border only changes colour > then the label cannot shift by 1px", () => {
    // Both must carry borderWidth, or activating a tab would re-layout its content.
    expect(styleBlock("tabButton")).toMatch(/borderWidth: 1/);
    expect(styleBlock("tabButton")).toMatch(/borderColor: "transparent"/);
    expect(styleBlock("tabButtonActive")).not.toMatch(/borderWidth/);
  });

  /**
   * The rule that must never break: the selected tab and Task cannot give width
   * back, so their labels cannot be clipped.
   */
  it("width > given the selected tab or Task > then it can never shrink", () => {
    expect(styleBlock("tabSegmentKeepsLabel")).toMatch(/flexShrink: 0/);
  });

  it("width > given the remaining tab > then it absorbs the leftover and may clip", () => {
    const absorbs = styleBlock("tabSegmentAbsorbs");

    expect(absorbs).toMatch(/flexShrink: 1/);
    // Without minWidth 0 a flex child refuses to shrink below its content, so the
    // row would outgrow the track instead of the label truncating.
    expect(absorbs).toMatch(/minWidth: 0/);
  });

  /**
   * Surplus space is split evenly across all three, not piled onto the one segment
   * that can absorb it — that left a 235pt tab holding an 87pt label on a 468pt
   * viewport. Growing is safe because flexBasis stays auto: each segment starts at
   * its own content width and only the leftover is shared, so this is not a return
   * to the equal thirds this replaced.
   */
  it("width > given room to spare > then every segment grows, not just the absorbing one", () => {
    expect(styleBlock("tabSegmentKeepsLabel")).toMatch(/flexGrow: 1/);
    expect(styleBlock("tabSegmentAbsorbs")).toMatch(/flexGrow: 1/);

    // An explicit flexBasis or `flex:` shorthand would zero the basis and hand every
    // segment an equal share of the WHOLE track — the original bug.
    for (const key of ["tabSegmentKeepsLabel", "tabSegmentAbsorbs", "tabButton"]) {
      expect(styleBlock(key), key).not.toMatch(/flexBasis|flex:/);
    }
  });

  it("width > given the render > then the no-shrink style is chosen by selection OR Task", () => {
    // The rule itself, not just the presence of the styles: Task is pinned by id so
    // translating or renaming its label cannot silently unpin the anchor.
    expect(quest).toMatch(/active \|\| tab\.id === QUEST_TASK_TAB_ID/);
    expect(quest).toMatch(/QUEST_TASK_TAB_ID: QuestTabId = "tasks"/);
    expect(quest).toMatch(/keepsFullLabel[\s\S]{0,90}tabSegmentKeepsLabel/);
    expect(quest).toMatch(/tabSegmentAbsorbs/);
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

/**
 * Computed from the real palette rather than matched as source text, because the
 * numbers are the entire reason these colours were chosen. The active FILL is
 * 1.04:1 against the track in both themes — invisible — so if the border ever gets
 * "simplified" away, selection would be carried by label colour alone.
 */
describe("quest tab selection is perceivable in both themes", () => {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };

  const luminance = (hex: string) => {
    const h = hex.replace("#", "");
    const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const contrast = (a: string, b: string) => {
    const [l1, l2] = [luminance(a), luminance(b)];
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const themes = [
    { colors: lightColors, name: "light" },
    { colors: darkColors, name: "dark" },
  ];

  it("fill > given either theme > then it is far too weak to carry selection alone", () => {
    // Documents WHY the border exists. If a palette change ever makes the fill
    // strong on its own, this fails and the border can be reconsidered.
    for (const { colors, name } of themes) {
      expect(contrast(colors.card, colors.fieldMuted), name).toBeLessThan(1.5);
    }
  });

  it("outline > given either theme > then the boundary clears 3:1", () => {
    for (const { colors, name } of themes) {
      const border = pickThemed(colors, colors.accentSoft, colors.primary);
      expect(contrast(border, colors.fieldMuted), name).toBeGreaterThanOrEqual(3);
    }
  });

  it("active label > given either theme > then 12px text clears 4.5:1 on the fill", () => {
    for (const { colors, name } of themes) {
      const tint = pickThemed(colors, colors.accent, colors.primaryDark);
      expect(contrast(tint, colors.card), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  /**
   * Regression guard on the specific slip this replaced: primaryDark was the active
   * label in both themes, which is 2.94:1 on the light card.
   */
  it("active label > given light mode > then primaryDark alone would not have passed", () => {
    expect(contrast(lightColors.primaryDark, lightColors.card)).toBeLessThan(4.5);
  });

  it("inactive label > given either theme > then it is unchanged by this work", () => {
    // Not asserting 4.5 here: colors.muted on the track is 3.84:1 in light mode, a
    // pre-existing app-wide value used in hundreds of places. Out of scope for a tab
    // strip, but pinned so it is a known number rather than a surprise.
    expect(contrast(lightColors.muted, lightColors.fieldMuted)).toBeGreaterThan(3);
    expect(contrast(darkColors.muted, darkColors.fieldMuted)).toBeGreaterThan(4.5);
  });
});

