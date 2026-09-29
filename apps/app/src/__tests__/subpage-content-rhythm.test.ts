import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { spacing } from "@mobile/theme/tokens";

import { readSourceWithSplitModules } from "../test-support/splitScreenSources";
import { styleBlocks } from "../test-support/spendFigureStyles";

/*
 * Founder call 2026-08-14: every page on the locked sub-page layout uses ONE rhythm —
 * Personal Information's. 24 between cards, 16 around the edge.
 *
 * SUPERSEDES the 2026-08-13 call that gave "major sections" a wider 40 (`sectionStackGap`,
 * set by Account Settings, adopted by My Wallet and Withdraw Methods). The founder was
 * shown both rhythms side by side on 2026-08-14 and chose the single 24. The old token and
 * its `section-stack-gap` suite are removed with this change rather than left to describe
 * a rule that no longer holds.
 *
 * The mechanism matters as much as the numbers. `contentStyle` used to REPLACE the frame's
 * rhythm, so every page restated gap and padding — and six pages ended up with five
 * different answers. The frame now applies the rhythm ALWAYS and layers `contentStyle` on
 * top for the things that genuinely are per-page (a desktop max width). A page therefore
 * cannot set spacing by accident; it has to fight this suite to do it.
 *
 * Source-read suite — the repo idiom for layout parity, paired with browser verification.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const FRAME_FILE = "src/components/ProfileSubPageFrame.tsx";

/** Spacing properties the frame owns. No page may declare one in its `contentStyle`. */
const OWNED_BY_THE_FRAME = [
  "gap",
  "rowGap",
  "columnGap",
  "padding",
  "paddingHorizontal",
  "paddingVertical",
  "paddingTop",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
] as const;

/**
 * Every page on the locked layout, with the style it hands to `contentStyle` (null when it
 * passes none, which is the preferred state — the page then simply inherits the rhythm).
 *
 * Exhaustive on purpose: a new page that mounts the frame without appearing here fails
 * `every page on the frame is accounted for`, so it cannot quietly reintroduce its own
 * spacing.
 */
const FRAME_PAGES: ReadonlyArray<{
  file: string;
  contentStyle: string | null;
}> = [
  { file: "src/screens/CustomerServicesScreen.tsx", contentStyle: null },
  { file: "src/screens/CustomerProfileDetailScreen.tsx", contentStyle: null },
  /*
   * Joined 2026-09-13, adopting the frame in place of hand-rolled chrome. It
   * had no back row at all — the only affordance was the bottom nav, which
   * goes somewhere else — and it declared its own viewport, scroller, footer
   * slot and nav. Keeps a contentStyle for the 800px reading width a legal
   * document needs on desktop; no spacing in it.
   */
  {
    file: "src/screens/CustomerLegalDocumentScreen.tsx",
    contentStyle: "reading",
  },
  /*
   * Joined 2026-09-13, the second clone to adopt the frame. It hand-rolled the
   * whole thing — viewport, scroller, top bar, a `listSheet` that restated the
   * frame's sheet value for value, a desktop surface and its own bottom nav.
   * Passes no contentStyle: a list needs no reading width.
   */
  {
    file: "src/screens/CustomerLegalIndexScreen.tsx",
    contentStyle: null,
  },
  {
    file: "src/screens/CustomerProfileLinkEmailScreen.tsx",
    contentStyle: null,
  },
  // Keeps a contentStyle for its desktop reading width only — no spacing in it.
  {
    file: "src/screens/CustomerCreditScoreScreen.tsx",
    contentStyle: "contentDesktop",
  },
  { file: "src/screens/CustomerWithdrawMethodScreen.tsx", contentStyle: null },
  { file: "src/screens/CustomerMissingOrdersScreen.tsx", contentStyle: null },
  // #2302. Passes no contentStyle: the list, the pager and the helper link all
  // sit on the frame's own 24/16 rhythm, which is the preferred state.
  { file: "src/screens/CustomerActivityScreen.tsx", contentStyle: null },
  { file: "src/screens/CustomerWalletScreen.tsx", contentStyle: null },
  { file: "src/screens/CustomerMoneyActionScreen.tsx", contentStyle: null },
  // Keeps a contentStyle for its desktop reading width only — no spacing in it.
  {
    file: "src/screens/CustomerAccountSettingsScreen.tsx",
    contentStyle: "content",
  },
  // Joined 2026-08-14, the last page still hand-rolling the frame. It had drifted
  // furthest: gap 40 and paddingBottom 118 against the locked 24/16.
  { file: "src/screens/CustomerFavoriteBrandsScreen.tsx", contentStyle: null },
  // Joined 2026-08-14. This one drew no frame at all — no sheet, no title, and no way
  // back — so there was nothing to un-drift, only to adopt. The file also holds the
  // Quest TAB, which is not a sub-page and keeps its own shell.
  { file: "src/screens/CustomerQuestScreen.tsx", contentStyle: null },
  // Joined 2026-08-14. Its card carried `padding: spacing.lg` inside a sheet that
  // already gutters 16, so its content sat further from the edge than its siblings'.
  { file: "src/screens/CustomerAgeVerificationScreen.tsx", contentStyle: null },
  // Joined 2026-08-14. #1423 had already copied the frame's back row onto it by hand;
  // adopting the frame retires the copy.
  { file: "src/screens/CustomerLegalTermsScreen.tsx", contentStyle: null },
  // Joined 2026-08-14. Its own rhythm was gap 28 / paddingBottom 112.
  { file: "src/screens/CustomerPrivacyCenterScreen.tsx", contentStyle: null },
  // Born on the frame (2026-09-16): the missing-invite claim moved off the
  // Referral page to its own sub-page, so it never had a rhythm of its own to
  // un-drift. One card, on the frame's 24/16.
  { file: "src/screens/CustomerMissingInviteScreen.tsx", contentStyle: null },
  // Joined 2026-08-14. It carried TWO rhythms — gap 26 / paddingBottom 118 on mobile and
  // gap 32 on desktop — plus its own ScrollView nested inside the frame's, and a 1040pt
  // minHeight standing in for the frame's fill chain.
  { file: "src/screens/CustomerReferralScreen.tsx", contentStyle: null },
  // New 2026-08-17 — born on the frame, so it has no rhythm of its own to retire. Its
  // three FAQ groups are direct children, and take the locked 24 between them.
  { file: "src/screens/CustomerFaqsScreen.tsx", contentStyle: null },
  { file: "src/screens/CustomerSpendScreen.tsx", contentStyle: null },
  /*
   * GoGoSpend's one-off first look, which renders INSTEAD of the screen above
   * until the phone has dismissed it once. It moved out of that file when the
   * screen was split and brought its frame with it; it supplies no
   * contentStyle, same as its parent.
   */
  { file: "src/spend/SpendIntroScreen.tsx", contentStyle: null },
  // Joined 2026-08-30 with the GoGoSpend front-page rebuild: the import
  // instructions that used to fill the front page moved to their own page,
  // and "View all" is the day-by-day list the front page links to.
  { file: "src/screens/CustomerSpendImportScreen.tsx", contentStyle: null },
  { file: "src/screens/CustomerSpendAllScreen.tsx", contentStyle: null },
  { file: "src/screens/CustomerWalletCouponsScreen.tsx", contentStyle: null },
];

/**
 * Pull one `StyleSheet.create` entry's body, comments stripped.
 *
 * Delegates the FINDING to the shared scanner, which closes a block on its
 * brace rather than on a newline. The local regex this replaced needed
 * `\n<indent>},` to terminate, which a single-line entry — `reading: {
 * maxWidth: 800 },` — never produces: it ran on and swallowed the style after
 * it, then reported that style's spacing as this one's. The same hole was
 * fixed in `styleBlocks` itself; this was a third copy of it.
 */
function styleBody(source: string, name: string): string {
  const body = styleBlocks(source).get(name);
  if (body === undefined) {
    throw new Error(`style "${name}" not found`);
  }
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith("//") &&
        !line.startsWith("*") &&
        !line.startsWith("/*"),
    )
    .join(" ");
}

/** Every non-test source file that mounts the frame. */
function filesUsingTheFrame(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(mobileRoot, dir), {
      withFileTypes: true,
    })) {
      const relative = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__") walk(relative);
        continue;
      }
      if (!entry.name.endsWith(".tsx")) continue;
      if (/\.(test|spec)\.tsx$/.test(entry.name)) continue;
      if (relative === FRAME_FILE) continue;
      if (/<ProfileSubPageFrame\b/.test(read(relative))) found.push(relative);
    }
  };
  walk("src");
  return found.sort();
}

describe("Sub-page content rhythm — one spacing for every page on the locked layout", () => {
  it("the frame holds the rhythm, and it is Personal Information's", () => {
    const frameFile = read(FRAME_FILE);
    const body = styleBody(frameFile, "defaultContent");

    expect(spacing.lg).toBe(24);
    expect(spacing.md).toBe(16);
    expect(body).toContain("gap: spacing.lg,");
    expect(body).toContain("padding: spacing.md,");
  });

  it("the rhythm is always applied, not something a page can replace", () => {
    const frameFile = read(FRAME_FILE);

    // The old form was `contentStyle ?? styles.defaultContent` — an either/or, which is
    // why six pages each restated spacing. Order matters: rhythm first so a page's own
    // entry can still add non-spacing properties, clearance last so no page can drop it.
    expect(frameFile).toMatch(
      /\[\s*styles\.defaultContent\s*,\s*contentStyle\s*,\s*isDesktop \? null : styles\.contentBottomClearance\s*,?\s*\]/,
    );
    expect(frameFile).not.toContain("contentStyle ?? styles.defaultContent");
  });

  it("the bottom clearance is for the bottom nav, so it stops where the nav does", () => {
    /*
     * The clearance is `bottomNavClearance + 18` — room for the floating nav.
     * It was applied on every width, and the nav only exists on phone: the
     * frame's own shell renders it when `!isDesktop`. So every desktop page
     * carried 126pt of dead space inside its card, below the last card and
     * above nothing.
     *
     * AccountPageShell already gates the identical formula on whether the nav
     * is actually shown; this is the frame catching up to its own shell. A page
     * still cannot drop the clearance — only the width decides.
     */
    const frameFile = read(FRAME_FILE);
    expect(frameFile).toMatch(
      /isDesktop \? null : styles\.contentBottomClearance/,
    );
  });

  it.each(FRAME_PAGES)(
    "$file > given the frame owns spacing > then the page declares none of its own",
    ({ file, contentStyle }) => {
      const source = read(file);

      if (contentStyle === null) {
        // A split screen is read with its extracted modules, which can mount the frame too.
        expect(
          readSourceWithSplitModules(mobileRoot, file),
          `${file} should pass no contentStyle`,
        ).not.toContain(
          "contentStyle=",
        );
        return;
      }

      const body = styleBody(source, contentStyle);

      for (const property of OWNED_BY_THE_FRAME) {
        expect(body, `${file} > ${contentStyle} > ${property}`).not.toMatch(
          new RegExp(`\\b${property}:`),
        );
      }
    },
  );

  it("the superseded 40 rhythm is gone, token and all", () => {
    // Left in place it would be a named, documented invitation to reintroduce the second
    // rhythm the founder just removed.
    expect(read("src/theme/tokens.ts")).not.toContain("sectionStackGap");

    for (const { file } of FRAME_PAGES) {
      expect(
        readSourceWithSplitModules(mobileRoot, file),
        `${file} still reads the removed token`,
      ).not.toContain(
        "sectionStackGap",
      );
    }
  });

  /*
   * Founder call 2026-08-14, second half: page padding is applied ONCE, by the frame.
   *
   * Missing Orders read 32 from the sheet edge, not 16 — the frame padded the page and
   * then the form block padded itself again. The block has no fill and no border, so the
   * second inset bought nothing; it just made the form narrower than every other page.
   *
   * A block WITH chrome is different and keeps its own padding: that is the space between
   * a card's edge and its contents, not page padding. The claim-history card directly
   * below this one is exactly that case, and is deliberately untouched.
   */
  const PLAIN_TOP_LEVEL_BLOCKS: ReadonlyArray<{ file: string; style: string }> =
    [
      {
        file: "src/screens/CustomerMissingOrdersScreen.tsx",
        style: "formPanel",
      },
    ];

  it.each(PLAIN_TOP_LEVEL_BLOCKS)(
    "$file > $style > given no fill and no border > then it does not pad the page a second time",
    ({ file, style }) => {
      const body = styleBody(read(file), style);

      // The premise: if this block ever gains chrome, its padding becomes legitimate and
      // this assertion should be reconsidered rather than silently satisfied.
      expect(body, `${style} has chrome; re-check the rule`).not.toMatch(
        /\b(backgroundColor|borderWidth|borderColor):/,
      );

      for (const property of OWNED_BY_THE_FRAME) {
        if (!property.startsWith("padding")) continue;
        expect(body, `${file} > ${style} > ${property}`).not.toMatch(
          new RegExp(`\\b${property}:`),
        );
      }
    },
  );

  it("every page on the frame is accounted for", () => {
    const listed = new Set(FRAME_PAGES.map((page) => page.file));
    const unaccounted = filesUsingTheFrame().filter(
      (file) => !listed.has(file),
    );

    expect(unaccounted).toEqual([]);
  });

  it("every listed page still exists", () => {
    for (const { file } of FRAME_PAGES) {
      expect(
        fs.existsSync(path.join(mobileRoot, file)),
        `${file} is listed but missing`,
      ).toBe(true);
    }
  });
});
