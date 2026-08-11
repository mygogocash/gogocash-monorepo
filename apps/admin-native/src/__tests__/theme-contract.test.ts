/**
 * The colour/typography gate, and the migration ratchet.
 *
 * WHY A SOURCE SCAN AND NOT A LINT RULE: this app has no ESLint config and no
 * `lint` script. A custom no-literal-colour rule would mean new devDependencies
 * under `min-release-age=7`, a new config and a new CI task. A Vitest source scan
 * costs none of that, runs inside the existing `npm test`, and is already this
 * app's idiom (`routes-match-registry.test.ts`, `static-screens.test.ts`,
 * `eas-config.test.ts` all assert over files on disk).
 *
 * THE RATCHET: `UNMIGRATED` lists the files that still carry raw literals. The
 * count may only fall. A new file cannot be added (the count would rise) and a
 * migrated file must be deleted from the list (a stale entry fails the existence
 * check). That array is the migration progress bar, and it is what makes "no big
 * bang rewrite" enforceable rather than aspirational.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  AA_NON_TEXT,
  AA_TEXT,
  classifyDevice,
  contrastRatioRounded,
  control,
  dayColors,
  flatten,
  heroMetric,
  nightColors,
} from "@admin/theme";

const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(ROOT, "src");
const APP = path.join(ROOT, "app");

/** `src/theme` owns the literals; tests and stubs quote them as data. */
const EXEMPT_DIRS = ["src/theme", "src/__tests__", "src/test-support"];

/**
 * Files that still carry raw literals, pending migration. ONLY REMOVE ENTRIES.
 *
 * Seeded from the 36 files that declared `fontSize`/`fontWeight` locally before
 * the theme layer existed — one `StyleSheet.create` per file, zero sharing.
 */
const UNMIGRATED: readonly string[] = [
  // app/brands/[id].tsx — MIGRATED.
  // app/coupon/[couponId]/insight.tsx — MIGRATED.
  // app/index.tsx — MIGRATED.
  // src/charts/BarChart.tsx — MIGRATED. Removing an entry is how this list moves;
  // the count may only fall.
  // src/money-path/MoneyPathListScreen.tsx — MIGRATED.
  // src/mutations/ConfirmWriteSheet.tsx — MIGRATED.
  // src/screens/ActivityScreen.tsx — MIGRATED.
  // src/screens/AdminUsersScreen.tsx — MIGRATED.
  // src/screens/AppOpenPopupSettingsScreen.tsx — MIGRATED.
  // src/screens/AppOpenPopupStatusScreen.tsx — MIGRATED.
  // src/screens/BannerSlotsScreen.tsx — MIGRATED.
  // src/screens/BrandCreateScreen.tsx — MIGRATED.
  // src/screens/BrandsScreen.tsx — MIGRATED.
  // src/screens/CatalogListScreen.tsx — MIGRATED.
  // src/screens/CatalogOverviewScreen.tsx — MIGRATED.
  // src/screens/CategoriesScreen.tsx — MIGRATED.
  // src/screens/CouponScreen.tsx — MIGRATED.
  // src/screens/CreditScoreScreen.tsx — MIGRATED.
  // src/screens/DashboardScreen.tsx — MIGRATED.
  // src/screens/ExecutiveScreen.tsx — MIGRATED.
  // src/screens/FeeRateScreen.tsx — MIGRATED.
  // src/screens/ManualConversionScreen.tsx — MIGRATED.
  // src/screens/MyCashbackScreen.tsx — MIGRATED.
  // src/screens/PartnerDetailScreen.tsx — MIGRATED.
  // src/screens/PartnersScreen.tsx — MIGRATED.
  // src/screens/PendingOfferReviewScreen.tsx — MIGRATED.
  // src/screens/ProfileScreen.tsx — MIGRATED.
  // src/screens/QuestCampaignScreen.tsx — MIGRATED.
  // src/screens/ReferralScreen.tsx — MIGRATED.
  // src/screens/RolesScreen.tsx — MIGRATED.
  // src/screens/SignInScreen.tsx — MIGRATED.
  // src/screens/StaticInfoScreen.tsx — MIGRATED.
  // src/screens/UsersScreen.tsx — MIGRATED.
  // src/screens/ValueGrantScreen.tsx — MIGRATED.
  // src/screens/WebFallbackScreen.tsx — MIGRATED.
  // src/screens/WithdrawDetailScreen.tsx — MIGRATED. The ratchet is at ZERO:
  // every file under src/ and app/ now sources its colours and type from the
  // theme. That makes flipping DARK_MODE_ENABLED possible — it does not flip it;
  // see src/theme/darkModeFlag.ts for what that separate change requires.
];

const UNMIGRATED_SEED_COUNT = 36;

/**
 * Blank comment BODIES while preserving every byte offset and newline.
 *
 * Without this, `PR #1632` in a docblock (`src/api/manualConversionApi.ts:5`)
 * reads as the colour `#1632`. Issue references are the single largest source of
 * false positives for a hex scanner, which is why the web admin's own gate
 * (`apps/admin/scripts/check-dark-pairs.mjs`) masks comments too.
 */
function maskComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

function walk(dir: string): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    if (!/\.tsx?$/.test(entry.name)) return [];
    return [full];
  });
}

type SourceFile = { readonly rel: string; readonly masked: string };

function sourceFiles(): readonly SourceFile[] {
  return [...walk(SRC), ...walk(APP)]
    .map((full) => ({
      rel: path.relative(ROOT, full),
      masked: maskComments(readFileSync(full, "utf8")),
    }))
    .filter(({ rel }) => !EXEMPT_DIRS.some((dir) => rel.startsWith(dir)))
    .sort((a, b) => a.rel.localeCompare(b.rel));
}

const FILES = sourceFiles();
const MIGRATED = FILES.filter((f) => !UNMIGRATED.includes(f.rel));

/** 3-digit-aware and case-insensitive, or it misses `#fff`. */
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const RGB_FN = /\brgba?\(/;
const FONT_LITERAL = /\bfont(?:Size|Weight):\s*(?:\d|")/;

describe("theme contract — the ratchet", () => {
  it("lists no more unmigrated files than it started with", () => {
    expect(UNMIGRATED.length).toBeLessThanOrEqual(UNMIGRATED_SEED_COUNT);
  });

  it("is CLOSED at zero — a new file cannot buy itself an exemption", () => {
    // The `<= 36` assertion above was the ratchet while the migration ran. It is
    // not sufficient now the list is empty: `1 <= 36` passes, so a new file that
    // failed the literal rules could be added here and CI would stay green while
    // the docblock above kept claiming the ratchet is at zero. Dark mode depends on
    // that claim being true — every screen must set an explicit text colour, or a
    // #090D16 canvas renders black-on-black.
    //
    // Re-opening this is a deliberate act: delete this assertion in a commit that
    // says why, rather than appending to the array and finding CI silently allows it.
    expect(UNMIGRATED).toEqual([]);
  });

  it("has no stale entries — every unmigrated file still exists", () => {
    const onDisk = new Set(FILES.map((f) => f.rel));
    const missing = UNMIGRATED.filter((rel) => !onDisk.has(rel));
    expect(missing).toEqual([]);
  });
});

describe("theme contract — migrated files own no raw values", () => {
  it("declares no colour literal outside src/theme", () => {
    const offenders = MIGRATED.filter(
      (f) => HEX.test(f.masked) || RGB_FN.test(f.masked),
    ).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it("declares no fontSize or fontWeight outside src/theme/typography.ts", () => {
    const offenders = MIGRATED.filter((f) => FONT_LITERAL.test(f.masked)).map(
      (f) => f.rel,
    );
    expect(offenders).toEqual([]);
  });

  it("resolves the theme only inside src/theme", () => {
    const offenders = FILES.filter((f) =>
      /\buseColorScheme\b|\bDimensions\b/.test(f.masked),
    ).map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
});

describe("theme contract — tabular figures live in exactly one file", () => {
  it("declares 'tabular-nums' only in src/theme/numeric.ts", () => {
    const declaring = [...walk(SRC), ...walk(APP)]
      .filter((full) => !/__tests__/.test(full))
      .filter((full) =>
        maskComments(readFileSync(full, "utf8")).includes("tabular-nums"),
      )
      .map((full) => path.relative(ROOT, full));
    expect(declaring).toEqual(["src/theme/numeric.ts"]);
  });

  it("gives every hero metric tabular figures, on every breakpoint", () => {
    const scales = ["metricSmall", "metric", "metricXL"] as const;
    const devices = ["mobile", "tablet", "desktop"] as const;
    for (const scale of scales) {
      for (const device of devices) {
        expect(heroMetric(scale, device).fontVariant).toEqual(["tabular-nums"]);
      }
    }
  });
});

describe("theme contract — the 44pt floor", () => {
  it("keeps every interactive token at or above 44", () => {
    expect(control.minTouch).toBe(44);
    expect(control.inputHeight).toBeGreaterThanOrEqual(44);
    expect(control.buttonHeight).toBeGreaterThanOrEqual(44);
    expect(control.iconButton).toBeGreaterThanOrEqual(44);
  });

  it("keeps display-row density strictly below the touch floor", () => {
    // Density is allowed to come from non-interactive rows, and ONLY from those.
    expect(control.displayRow).toBeLessThan(control.minTouch);
    expect(control.displayRowDense).toBeLessThan(control.displayRow);
  });

  it("exposes no compact interactive height", () => {
    // docs/UI_DESIGN_SYSTEM.md §1: 40pt was set on 2026-08-05 and reversed the
    // same day. There is deliberately no shrink-a-button token.
    const interactive = Object.entries(control).filter(([key]) =>
      /Height|minTouch|iconButton/.test(key),
    );
    for (const [, value] of interactive) {
      expect(value).toBeGreaterThanOrEqual(44);
    }
  });
});

describe("theme contract — day mode contrast", () => {
  it("keeps body text ramps at AA", () => {
    expect(
      contrastRatioRounded(dayColors.ink, dayColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(dayColors.ink, dayColors.canvas),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(dayColors.inkMuted, dayColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(dayColors.inkSubtle, dayColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("BANS mint as day-mode text — this is why accentText exists", () => {
    // #00CC99 on #F8FAFC is 1.99:1. If someone "makes the mint pop" by using
    // `accent` for a label, this assertion is the thing that stops it.
    expect(
      contrastRatioRounded(dayColors.accent, dayColors.canvas),
    ).toBeLessThan(AA_NON_TEXT);
    expect(contrastRatioRounded(dayColors.accent, dayColors.card)).toBeLessThan(
      AA_NON_TEXT,
    );
    // ...and the substitute passes.
    expect(
      contrastRatioRounded(dayColors.accentText, dayColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(dayColors.accentText, dayColors.canvas),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("labels a mint fill with ink, never white", () => {
    expect(
      contrastRatioRounded(dayColors.onAccent, dayColors.accentFill),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    // White on mint is 2.08:1.
    expect(
      contrastRatioRounded("#FFFFFF", dayColors.accentFill),
    ).toBeLessThan(AA_NON_TEXT);
  });

  it("BANS amber as day-mode text — this is why warningText exists", () => {
    expect(contrastRatioRounded(dayColors.warning, dayColors.card)).toBeLessThan(
      AA_TEXT,
    );
    expect(
      contrastRatioRounded(dayColors.warningText, dayColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("keeps danger text at AA", () => {
    expect(
      contrastRatioRounded(dayColors.danger, dayColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("meets 1.4.11 for focus rings, control borders and chart marks", () => {
    expect(
      contrastRatioRounded(dayColors.focusRing, dayColors.canvas),
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    expect(
      contrastRatioRounded(dayColors.controlBorder, dayColors.field),
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    expect(
      contrastRatioRounded(dayColors.chartSeries[0]!, dayColors.chartTrack),
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    // The decorative hairline is exempt — it identifies no control.
    expect(contrastRatioRounded(dayColors.border, dayColors.card)).toBeLessThan(
      AA_NON_TEXT,
    );
    // And mint is NOT an acceptable day chart mark: 1.90:1 on the track.
    expect(
      contrastRatioRounded(dayColors.accent, dayColors.chartTrack),
    ).toBeLessThan(AA_NON_TEXT);
  });

  it("keeps a mint container legible only WITH its border", () => {
    // The 10% wash alone is 1.09:1 against the card — invisible on its own.
    expect(
      contrastRatioRounded(dayColors.accentContainer, dayColors.card),
    ).toBeLessThan(1.5);
    expect(dayColors.accentContainerBorder).not.toBe(dayColors.accentContainer);
  });
});

describe("theme contract — night mode contrast", () => {
  it("keeps body text ramps at AA", () => {
    expect(
      contrastRatioRounded(nightColors.ink, nightColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(nightColors.ink, nightColors.canvas),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(nightColors.inkMuted, nightColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(nightColors.inkSubtle, nightColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("ALLOWS mint as night text — the day ban is day-only", () => {
    expect(
      contrastRatioRounded(nightColors.accentText, nightColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("keeps status text at AA on both the card and its own tint", () => {
    expect(
      contrastRatioRounded(nightColors.warningText, nightColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(
      contrastRatioRounded(nightColors.danger, nightColors.card),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    // The tint must be flattened onto the card first: measuring against a raw
    // rgba() compares the text to full-strength red, which never renders.
    const dangerTint = flatten(nightColors.dangerSoft, nightColors.card);
    // dangerText is the LIGHTER red on purpose — #EF4444 on its own tint is
    // 4.04:1 and fails, while #FCA5A5 clears AA comfortably.
    expect(
      contrastRatioRounded(nightColors.dangerText, dangerTint),
    ).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatioRounded(nightColors.danger, dangerTint)).toBeLessThan(
      AA_TEXT,
    );
  });

  it("keeps the decorative-grey ramp out of text duty", () => {
    // #6B7280 is 3.67:1 on the card — legal as a glyph, illegal as text. Night
    // therefore has two text ramps, not three.
    expect(
      contrastRatioRounded(nightColors.iconDecorative, nightColors.card),
    ).toBeLessThan(AA_TEXT);
  });

  it("meets 1.4.11 for chart marks", () => {
    expect(
      contrastRatioRounded(nightColors.chartSeries[0]!, nightColors.chartTrack),
    ).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  it("builds elevation from surfaces and a rim, not from shadow", () => {
    // The ladder rises, so depth is readable without a shadow...
    const canvasToCard = contrastRatioRounded(
      nightColors.card,
      nightColors.canvas,
    );
    const canvasToRaised = contrastRatioRounded(
      nightColors.cardRaised,
      nightColors.canvas,
    );
    const canvasToFloating = contrastRatioRounded(
      nightColors.cardFloating,
      nightColors.canvas,
    );
    expect(canvasToRaised).toBeGreaterThan(canvasToCard);
    expect(canvasToFloating).toBeGreaterThan(canvasToRaised);
    // ...but stays subtle: a big jump reads as a different app section.
    expect(canvasToFloating).toBeLessThan(2);
    // And ink survives the whole ladder.
    expect(
      contrastRatioRounded(nightColors.ink, nightColors.cardFloating),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("theme contract — responsive classification", () => {
  it("classifies by the short edge, so a rotated phone stays mobile", () => {
    expect(classifyDevice(390, 844)).toBe("mobile");
    // The same phone in landscape is 844 wide — a width-only check would call
    // this a tablet and render a 2-column grid on a 390pt-tall strip.
    expect(classifyDevice(844, 390)).toBe("mobile");
  });

  it("classifies tablets and desktops from the shared breakpoints", () => {
    expect(classifyDevice(768, 1024)).toBe("tablet");
    expect(classifyDevice(1024, 768)).toBe("tablet");
    expect(classifyDevice(1280, 1024)).toBe("desktop");
    expect(classifyDevice(1440, 1080)).toBe("desktop");
  });
});
