import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// CustomerCreditScoreScreen renders inside AccountPageShell, which reaches i18n/LocaleProvider
// (-> CustomerLocaleRegionControl -> expo-localization -> expo-modules-core, which touches the
// native `expo` global that does not exist under happy-dom: "__DEV__ is not defined"). Device
// locale is not under test, so mock the module at the seam — the same pattern the sibling
// quest/wallet/auth render tests use. (No @mobile/observability mock needed: this screen does
// not import Sentry — verified in source.)
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/rating/useUserRating", async () => {
  const { mapRatingToViewModel } = await import("@mobile/rating/mapRatingToViewModel");
  return {
    useUserRating: () => ({
      viewModel: mapRatingToViewModel(null),
      status: "idle" as const,
      error: null,
      retry: () => undefined,
    }),
  };
});

import { haptics } from "@mobile/lib/haptics";
import { CustomerCreditScoreScreen } from "@mobile/screens/CustomerCreditScoreScreen";

// Wave B (B5) per-screen UX adoption for the "My Rating Score" credit dashboard (score hero,
// tier-progress card, points breakdown, benefit groups, boost card).
// RENDER suite: it MOUNTS the screen to prove it still renders after the additive changes, AND
// reads the screen source to assert a behavior/source signal for each applied Wave A foundation.
//
// useCopy is stubbed to a passthrough in the render harness (vitest.render.config.ts), so
// tc("...") returns the English literal verbatim — getByText asserts against English copy.
//
// Applied here:
//  - Haptics by the policy table: the breakdown row CTAs ("Start earning →" / "Complete
//    profile →") and the boost-card CTA are `Link asChild` navigations, so they play the
//    `navigate` moment, which is silent (haptic language, 2026-10-24; they used to buzz). Only
//    the load-failure Retry, which starts an action on THIS screen, plays `primaryPress`.
//  - Thai-truncation: numberOfLines on the copy that grows in Thai inside fixed-size chrome —
//    the tier label + points-to-trusted line, the score-row title/sublabel, the benefit
//    title/note, and the boost body.
//  - hitSlop: the breakdown row CTA (styles.rowCta) declares minHeight:38 (< the 44px tap
//    target), so it gets a hitSlop. (The top-bar back control has minHeight:48 AND a text label
//    beside the chevron, and the boost button has minHeight:48 — both already clear 44px.)
//
// Intentionally NOT adopted (NOTE for reviewer):
//  - useReducedMotion gate: the screen has NO screen-local Animated. ProgressTrack is a static
//    <View> with a fixed `width` (no gauge-fill / progress animation), and MotionPressable is
//    not used here. There is no motion to gate — adding the hook would be dead code. Skipped.
//  - Skeleton + Pull-to-refresh (RefreshControl): the entire screen renders from SYNCHRONOUS
//    design-parity data (webCreditScorePage, `as const`). It owns NO async resource, does NOT
//    use useCustomerAccountResource, and has no refetch — there is nothing to refresh or to
//    render a skeleton into. Same conclusion as the sibling B4/B5 static screens. Skipped.
//  - KeyboardAwareScreen: no text inputs on this screen. Skipped.
const creditScoreSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerCreditScoreScreen.tsx"),
  "utf8"
);

describe("CustomerCreditScoreScreen (render)", () => {
  it("mounts the credit-score dashboard without throwing", () => {
    expect(() => render(createElement(CustomerCreditScoreScreen))).not.toThrow();
  });

  it("renders the hero score, breakdown, benefits and boost sections", () => {
    render(createElement(CustomerCreditScoreScreen));
    // Hero label + breakdown/benefit section headings come straight from webCreditScorePage.
    expect(screen.getByText("Your Rating Score")).toBeTruthy();
    expect(screen.getByText("Earn more points")).toBeTruthy();
    expect(screen.getByText("What you get")).toBeTruthy();
    // The "Start earning →" CTA appears on both breakdown rows and the boost card (the
    // haptic-wired navigation controls), so assert at least one is present.
    expect(screen.getAllByText("Start earning →").length).toBeGreaterThan(0);
  });
});

describe("CustomerCreditScoreScreen — Wave B (B5) foundations adopted (source signals)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names its moments through the policy table: navigate on the Link CTAs, primaryPress on Retry", () => {
    expect(creditScoreSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(creditScoreSource).not.toContain('from "@mobile/lib/haptics"');
    // Format-agnostic (\s*[\s\S]*?) so a Prettier reflow doesn't break the assertion.
    expect(creditScoreSource).toMatch(
      /onPress=\{\(\) => \{?\s*[\s\S]*?playHaptic\("navigate"\)[\s\S]*?style=\{styles\.boostButton\}/
    );
    expect(creditScoreSource).toMatch(/playHaptic\("primaryPress"\);\s*onRetry\(\);/);
  });

  it("the CTAs that only navigate are silent (haptic language: navigate is none)", () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    render(createElement(CustomerCreditScoreScreen));

    for (const cta of screen.getAllByText("Start earning →")) fireEvent.click(cta);

    expect(moment).not.toHaveBeenCalled();
  });

  it("caps the tier label and points-to-trusted copy with numberOfLines (Thai truncation)", () => {
    // "Bronze" / "41 more points to Silver" grow in Thai under the centered hero.
    // Format-agnostic: assert numberOfLines={1} co-occurs with the style on the same <Text>.
    expect(creditScoreSource).toMatch(/numberOfLines=\{1\}\s+style=\{styles\.tierLabel\}/);
    expect(creditScoreSource).toMatch(/numberOfLines=\{[12]\}\s+style=\{styles\.mutedCenter\}/);
  });

  it("caps the score-row title/sublabel and benefit title/note with numberOfLines", () => {
    // Breakdown rows + benefit cards have fixed-height chrome; their copy overflows in Thai.
    expect(creditScoreSource).toMatch(/numberOfLines=\{[12]\}\s+style=\{styles\.scoreRowTitle\}/);
    expect(creditScoreSource).toMatch(/numberOfLines=\{1\}\s+style=\{styles\.scoreRowSub\}/);
    expect(creditScoreSource).toMatch(/numberOfLines=\{[12]\}\s+style=\{styles\.benefitTitle\}/);
    expect(creditScoreSource).toMatch(/numberOfLines=\{[12]\}\s+style=\{styles\.benefitNote\}/);
  });

  it("gives the row CTA a hitSlop for a comfortable tap target", () => {
    // styles.rowCta is 44px (web h-11 parity); the hitSlop keeps the target generous.
    expect(creditScoreSource).toContain("hitSlop=");
    expect(creditScoreSource).toMatch(/hitSlop=[\s\S]*?style=\{styles\.rowCta\}/);
  });

  it("aligns to the web desktop design: centered 672px column, web heading ink, gradient fills", () => {
    // Desktop centers the page in a max-w-2xl (672px) column like the web client container.
    expect(creditScoreSource).toContain("contentDesktop");
    expect(creditScoreSource).toContain("maxWidth: 672");
    // Score + section headings use the web's dark heading green; the score carries the
    // heaviest weight the app's typography rule allows (800 — no true 900 in DM Sans).
    expect(creditScoreSource).toContain('"#103522"');
    expect(creditScoreSource).toMatch(/scoreValue: \{[\s\S]*?fontWeight: "800"/);
    // Progress fills carry the web's #00AA80→#00CC99 fade, svg-painted now
    // (native parity): same colours, same order.
    expect(creditScoreSource).toContain("PROGRESS_FILL_STOPS");
    expect(creditScoreSource).toContain('["0", "#00AA80"]');
    expect(creditScoreSource).toContain('["1", "#00CC99"]');
    expect(creditScoreSource).toContain('direction="toRight" stops={PROGRESS_FILL_STOPS}');
    // The streak-tracker assertions (monthConnector / monthStatusPill / the
    // amber "#FEF3C7" pill) are gone with the card itself — it rendered a
    // literal [1, 2, 3] with month 2 always "In progress" and no streak is
    // measured anywhere in the product.
    // Mint card borders use the web --gc-border-mint token (light) with themed dark fallback.
    expect(creditScoreSource).toContain('pickThemed(colors, "#B7E7DB", colors.borderStrong)');
    expect(creditScoreSource).not.toContain('"#B7F0DC"');
  });
});

/*
 * Was "dark mode streak card surfaces". The streak card is gone, and with it
 * every month-pill assertion this block used to make. What survives is the one
 * claim that still has a subject: the mint card border must be themed rather
 * than a hardcoded light-mode hex, which on this screen now means the boost card.
 */
describe("CustomerCreditScoreScreen — dark mode mint surfaces (source signals)", () => {
  it("themes the mint card border with pickThemed instead of a raw light-mode hex", () => {
    expect(creditScoreSource).toContain('pickThemed(colors, "#B7E7DB", colors.borderStrong)');
    expect(creditScoreSource).not.toMatch(/boostCard:[\s\S]*?borderColor:\s*"#B7E7DB"/);
  });

  it("no longer carries any streak-card styling to theme", () => {
    // Fence: re-adding the card would reintroduce these, and it must not come
    // back as styling without real streak data behind it.
    expect(creditScoreSource).not.toContain("streakCard");
    expect(creditScoreSource).not.toContain("monthStatusPill");
    expect(creditScoreSource).not.toContain("monthConnector");
  });
});

// #1426 — "the same progress is shown twice… Two bars, one meaning", and the
// already-finished tasks sat above the only actionable ones.
describe("CustomerCreditScoreScreen information hierarchy (#1426)", () => {
  it("states the points-to-next-tier delta once, not twice", () => {
    // The demo view model's delta. It used to render in BOTH CreditScoreHero and
    // CreditScoreProgressCard.
    render(createElement(CustomerCreditScoreScreen));
    expect(screen.getAllByText("41 more points to Silver")).toHaveLength(1);
  });

  it("draws exactly one progress bar", () => {
    // Source-level because the fill is a plain View with no accessible role, and
    // happy-dom gives react-native-web's div no selectable handle.
    const bars = creditScoreSource.match(/<ProgressTrack\b/g) ?? [];
    expect(bars).toHaveLength(1);
  });

  it("puts the actionable rows above the finished ones", () => {
    const { container } = render(createElement(CustomerCreditScoreScreen));
    const text = container.textContent ?? "";
    const todoAt = text.indexOf("Still to do");
    const completeAt = text.indexOf("Complete");

    expect(todoAt).toBeGreaterThanOrEqual(0);
    expect(completeAt).toBeGreaterThanOrEqual(0);
    expect(todoAt).toBeLessThan(completeAt);
  });

  it("renders the score and earned ticks as icons, not emoji", () => {
    // The ⭐ and ✅/🔒 the ticket called out as "assembled from a different app".
    expect(creditScoreSource).not.toContain('"✅ "');
    expect(creditScoreSource).not.toContain('"🔒 "');
    expect(creditScoreSource).not.toContain("webCreditScorePage.scoreEmoji");
    expect(creditScoreSource).toContain("StarIcon");
    expect(creditScoreSource).toContain("CheckCircleIcon");
    // colors.primary is #00CC99 in BOTH palettes (~2:1 on the white card), so an
    // icon must never take it. Fence the regression, not just the fix.
    expect(creditScoreSource).not.toMatch(/color=\{colors\.primary\}/);
  });

  it("uses one section-title scale for both section headings", () => {
    // Both now wear the app-wide locked section header (see section-header-lock) rather than
    // each declaring a size that happened to agree. One declaration, so they cannot diverge.
    for (const name of ["breakdownTitle", "benefitsTitle"]) {
      expect(creditScoreSource, name).toContain(`${name}: sectionHeaderStyle(colors),`);
    }
  });

  it("renders the tier ladder from the API, not a hardcoded list", () => {
    render(createElement(CustomerCreditScoreScreen));

    // All four rungs, with their score bands — the "destinations" section the
    // ticket asked for, which never existed before.
    for (const tierName of ["Bronze", "Silver", "Gold", "Platinum"]) {
      expect(screen.getAllByText(tierName).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByText("201 – 500 pts").length).toBeGreaterThan(0);
    expect(screen.getAllByText("801 – 1000 pts").length).toBeGreaterThan(0);
  });

  it("takes benefits from the ladder's keys instead of webDesignParity", () => {
    // The hardcoded arrays had drifted from the API config they mirrored — only
    // "Exclusive offers" still overlapped. The screen must no longer read them.
    // Match the array iteration, not the prefix: `activeBenefitsLabel` is still a
    // legitimate fixture string and shares the first 30 characters.
    expect(creditScoreSource).not.toMatch(/webCreditScorePage\.activeBenefits\.map/);
    expect(creditScoreSource).not.toMatch(/webCreditScorePage\.lockedBenefits\.map/);
    expect(creditScoreSource).toContain("rating.activeBenefits");
    expect(creditScoreSource).toContain("rating.lockedBenefits");
  });

  it("drops the per-benefit emoji with the hardcoded list", () => {
    // 💰📦🎯🎧✨ came from the fixture's `icon` field, which no longer exists.
    expect(creditScoreSource).not.toContain("styles.benefitIcon");
    expect(creditScoreSource).not.toContain("item.icon");
  });

  it("keeps the ladder free of a third progress bar", () => {
    // The ticket's section 2 explains destinations; repeating the bar here would
    // reintroduce exactly what #1519 removed.
    const bars = creditScoreSource.match(/<ProgressTrack\b/g) ?? [];
    expect(bars).toHaveLength(1);
  });

  it("sends no CTA to the home tab", () => {
    // Both the row CTA ternary and the boost card used href="/".
    expect(creditScoreSource).not.toMatch(/href="\/"/);
    expect(creditScoreSource).not.toContain('label === "Profile complete"');
  });
});
