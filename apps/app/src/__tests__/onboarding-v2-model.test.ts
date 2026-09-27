import { describe, expect, it } from "vitest";

import { lightColors } from "@mobile/theme/colorPalettes";
import {
  getServiceTone,
  mixHex,
  SERVICE_ART_ACCENTS,
} from "@mobile/theme/serviceColors";
import { translateCopy } from "@mobile/i18n/messages";
import {
  ONBOARDING_PAYOUTS_SINGLE_RAIL_TITLE,
  ONBOARDING_PAYOUTS_TITLE,
  onboardingPayoutsTitle,
  type OnboardingSlideId,
} from "@mobile/onboarding/onboardingCopy";
import {
  clearOnboardingV2Hero,
  ONBOARDING_V2_CARD,
  ONBOARDING_V2_PRIMARY_CTA,
  ONBOARDING_V2_SLIDE_STATUS,
  ONBOARDING_V2_SPARKLES,
  ONBOARDING_V2_STACK,
  ONBOARDING_V2_TONE,
  onboardingV2ArtScale,
  onboardingV2CardSize,
  onboardingV2ClusterLayout,
  onboardingV2HeroBox,
  onboardingV2Palette,
  onboardingV2StackLayout,
  onboardingV2TimelineLayout,
  overlapsOnboardingV2Hero,
  progressSegmentFill,
  type OnboardingV2Box,
} from "@mobile/onboarding/v2/onboardingV2Model";

/*
 * The v2 (Gojek story-intro) onboarding paints white text straight onto a
 * saturated per-slide gradient. White on the brand greens fails AA (#00CC99
 * is 2.08:1), so every stop is measured here rather than eyeballed: a retune
 * of a service hue that dims a slide below 4.5:1 fails this suite, not a
 * member's eyes.
 */
function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((index) =>
    Number.parseInt(hex.slice(index, index + 2), 16),
  );
  return (
    0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  );
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (left, right) => right - left,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

/** Today's story cards, in order (the last one carries Start earning). */
const CARD_IDS: readonly OnboardingSlideId[] = ["brands", "payouts", "golink"];
const LAST_ID = CARD_IDS[CARD_IDS.length - 1];
/** Welcome 2.0's slides. */
const WELCOME_IDS: readonly OnboardingSlideId[] = ["hook", "how_it_works", "golink"];
const ALL_IDS: readonly OnboardingSlideId[] = [...new Set([...CARD_IDS, ...WELCOME_IDS])];

describe("onboarding v2 slide palettes", () => {
  it("maps each card to its service tone and hero art, exactly", () => {
    expect(ONBOARDING_V2_TONE).toEqual({
      brands: { toneId: "shop", heroArtId: "shop" },
      payouts: { toneId: "spend", heroArtId: "spend" },
      golink: { toneId: "golink", heroArtId: "golink" },
      // Welcome 2.0 (brief §4.1): W1 in Shop, W2 in the GoGoTrack hue with
      // the Spend art (tracked, then withdrawn), W3 shares GoLink.
      hook: { toneId: "shop", heroArtId: "shop" },
      how_it_works: { toneId: "gototrack", heroArtId: "spend" },
    });
    // Every rendered card has a tone: a new card without one would fall back
    // to nothing and paint an unmeasured colour.
    for (const id of ALL_IDS) {
      expect(ONBOARDING_V2_TONE[id]).toBeDefined();
    }
  });

  it.each(WELCOME_IDS)(
    "given the Welcome %s slide > then white text (title, steps, I already have an account) clears 4.5:1 on both stops",
    (id) => {
      const palette = onboardingV2Palette(id, false);
      expect(contrastRatio(palette.text, palette.top)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(palette.text, palette.bottom)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("given Welcome 2.0 > then Get started is the pale-mint primary on every slide, at the 7:1 target", () => {
    expect(ONBOARDING_V2_PRIMARY_CTA).toEqual({
      fill: lightColors.primarySoft,
      label: lightColors.accent,
    });
    expect(
      contrastRatio(ONBOARDING_V2_PRIMARY_CTA.label, ONBOARDING_V2_PRIMARY_CTA.fill),
    ).toBeGreaterThanOrEqual(7);
  });

  it.each(CARD_IDS)(
    "given the %s slide > then white text clears 4.5:1 on both gradient stops",
    (id) => {
      const palette = onboardingV2Palette(id, id === LAST_ID);
      expect(palette.text).toBe(SERVICE_ART_ACCENTS.shine);
      expect(contrastRatio(palette.text, palette.top)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        contrastRatio(palette.text, palette.bottom),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(CARD_IDS)(
    "given the %s slide with a Next CTA > then the label clears 4.5:1 on its fill",
    (id) => {
      const palette = onboardingV2Palette(id, false);
      expect(palette.ctaFill).toBe(SERVICE_ART_ACCENTS.shine);
      expect(palette.ctaLabel).toBe(palette.bottom);
      expect(
        contrastRatio(palette.ctaLabel, palette.ctaFill),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("given the last slide > then Start earning is the pale-mint pill with the deep-green label (>= 4.5:1)", () => {
    const palette = onboardingV2Palette(LAST_ID, true);
    expect(palette.ctaFill).toBe(lightColors.primarySoft);
    expect(palette.ctaLabel).toBe(lightColors.accent);
    expect(
      contrastRatio(palette.ctaLabel, palette.ctaFill),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("builds every stop from the LIGHT service tone, so the story looks identical in dark mode", () => {
    for (const id of CARD_IDS) {
      const { toneId } = ONBOARDING_V2_TONE[id];
      const lightSolid = getServiceTone({ isDark: false }, toneId).solid;
      // The solid is theme-invariant by contract, and the palette never reads
      // a theme at all: same inputs, same output, whichever theme is live.
      expect(getServiceTone({ isDark: true }, toneId).solid).toBe(lightSolid);
      const palette = onboardingV2Palette(id, false);
      expect(palette.top).toBe(
        mixHex(lightSolid, SERVICE_ART_ACCENTS.depth, 0.2),
      );
      expect(palette.bottom).toBe(
        mixHex(lightSolid, SERVICE_ART_ACCENTS.depth, 0.36),
      );
      expect(palette.cardFill).toBe(
        mixHex(palette.top, SERVICE_ART_ACCENTS.shine, 0.22),
      );
      expect(onboardingV2Palette(id, false)).toEqual(palette);
    }
  });

  it("gives each slide its own colour, so a swipe visibly changes the story", () => {
    const tops = CARD_IDS.map((id) => onboardingV2Palette(id, false).top);
    expect(new Set(tops).size).toBe(CARD_IDS.length);
    const welcomeTops = WELCOME_IDS.map((id) => onboardingV2Palette(id, false).top);
    expect(new Set(welcomeTops).size).toBe(WELCOME_IDS.length);
  });
});

describe("onboarding v2 art at large text sizes", () => {
  it("given the default text size > then the art card is full size", () => {
    expect(onboardingV2ArtScale(1)).toBe(1);
    expect(onboardingV2ArtScale(0.85)).toBe(1);
    expect(onboardingV2CardSize(390, 1)).toEqual(onboardingV2CardSize(390));
  });

  it("given larger text > then the art card shrinks first, never below 55%", () => {
    expect(onboardingV2ArtScale(1.3)).toBeLessThan(1);
    expect(onboardingV2ArtScale(2)).toBeLessThan(onboardingV2ArtScale(1.5));
    expect(onboardingV2ArtScale(2)).toBeGreaterThanOrEqual(0.55);
    expect(onboardingV2ArtScale(3.1)).toBe(0.55);
    const full = onboardingV2CardSize(390);
    const large = onboardingV2CardSize(390, 2);
    expect(large.width).toBeLessThan(full.width);
    // Same Gojek proportions, just smaller.
    expect(large.height).toBe(Math.round(large.width * ONBOARDING_V2_CARD.aspect));
  });
});

describe("onboarding v2 card geometry", () => {
  it("pins the Gojek card proportions", () => {
    expect(ONBOARDING_V2_CARD).toMatchObject({
      radius: 32,
      aspect: 0.66,
      maxWidth: 340,
      sideInset: 32,
      breakout: 20,
    });
  });

  it("given a 390pt phone > then the card is 326 x 215, inset 32 each side", () => {
    expect(onboardingV2CardSize(390)).toEqual({ width: 326, height: 215 });
  });

  it("given a wide column > then the card caps at 340 wide", () => {
    expect(onboardingV2CardSize(480).width).toBe(340);
  });

  it("given no measured width yet > then the card collapses instead of going negative", () => {
    expect(onboardingV2CardSize(0)).toEqual({ width: 0, height: 0 });
  });
});

/** The phones the hero layout is measured on: small, common and large. */
const PHONE_WIDTHS = [320, 390, 430] as const;

function insideCard(
  box: OnboardingV2Box,
  card: { width: number; height: number },
): boolean {
  const slack = 0.001;
  return (
    box.left >= -slack &&
    box.top >= -slack &&
    box.left + box.width <= card.width + slack &&
    box.top + box.height <= card.height + slack
  );
}

describe("onboarding v2 hero box", () => {
  it("given a 390pt phone > then the hero is a 130dp square, 12dp in from the right, rising 20dp", () => {
    expect(onboardingV2HeroBox(326)).toEqual({
      left: 184,
      top: -20,
      width: 130,
      height: 130,
    });
  });

  it("keeps the clearance: a box touching the hero's edge overlaps, one 4dp away does not", () => {
    const hero = onboardingV2HeroBox(326);
    const beside = (gap: number) => ({
      left: hero.left - gap - 40,
      top: 0,
      width: 40,
      height: 40,
    });
    expect(overlapsOnboardingV2Hero(beside(0), hero)).toBe(true);
    expect(overlapsOnboardingV2Hero(beside(ONBOARDING_V2_CARD.heroClearance), hero)).toBe(
      false,
    );
  });

  it("given a chip with no v2 placement on the hero > then it moves the shorter way out, still inside the card", () => {
    const card = onboardingV2CardSize(390);
    const hero = onboardingV2HeroBox(card.width);
    // Just under the hero's left edge: sliding left is the short way out.
    const nearLeft = { left: hero.left + 4, top: 10, width: 50, height: 50 };
    const movedLeft = clearOnboardingV2Hero(nearLeft, card);
    expect(movedLeft).toEqual({ ...nearLeft, left: hero.left - 4 - 50 });
    // Low on the hero's right side: dropping below it is the short way out.
    const nearBottom = {
      left: card.width - 60,
      top: hero.top + hero.height - 10,
      width: 50,
      height: 50,
    };
    const movedDown = clearOnboardingV2Hero(nearBottom, card);
    expect(movedDown).toEqual({
      ...nearBottom,
      top: hero.top + hero.height + ONBOARDING_V2_CARD.heroClearance,
    });
    for (const moved of [movedLeft, movedDown]) {
      expect(overlapsOnboardingV2Hero(moved, hero)).toBe(false);
      expect(insideCard(moved, card)).toBe(true);
    }
    // A box already clear of the hero is left exactly where it was.
    const clear = { left: 0, top: 100, width: 40, height: 40 };
    expect(clearOnboardingV2Hero(clear, card)).toBe(clear);
  });

  it("given an unplaced chip > then the cluster falls back to its shared position, cleared of the hero", () => {
    const card = onboardingV2CardSize(390);
    const hero = onboardingV2HeroBox(card.width);
    const [box] = onboardingV2ClusterLayout(
      [{ id: "not-in-the-table", x: 0.9, y: 0.05, scale: 1 }],
      card,
    );
    expect(overlapsOnboardingV2Hero(box, hero)).toBe(false);
    expect(insideCard(box, card)).toBe(true);
  });

  it.each(PHONE_WIDTHS)(
    "given a %ipt phone > then no payout rail reaches the hero and every rail stays on the card",
    (phone) => {
      const card = onboardingV2CardSize(phone);
      const hero = onboardingV2HeroBox(card.width);
      const rails = onboardingV2StackLayout(5, card);
      expect(rails).toHaveLength(5);
      for (const rail of rails) {
        expect(overlapsOnboardingV2Hero(rail, hero)).toBe(false);
        expect(insideCard(rail, card)).toBe(true);
        expect(rail.width).toBeGreaterThan(0);
      }
      // Beside the hero the rails still stagger: the second is narrower and
      // sits against the hero side, the first against the left padding.
      const [first, second] = rails;
      expect(first.left).toBe(ONBOARDING_V2_STACK.padding);
      expect(second.width).toBeLessThan(first.width);
      expect(second.left + second.width).toBeCloseTo(first.left + first.width, 5);
      // Below the hero the last rail runs its full share of the card again.
      const inner = card.width - ONBOARDING_V2_STACK.padding * 2;
      const lastRail = rails[4];
      expect(lastRail.width).toBeCloseTo(inner * ONBOARDING_V2_STACK.widths[0], 5);
    },
  );
});

describe("onboarding v2 payout rails and W2 journey art", () => {
  it.each(PHONE_WIDTHS)(
    "given a %ipt phone > then one or three rails stay on the card, clear of the hero, and never balloon",
    (phone) => {
      const card = onboardingV2CardSize(phone);
      const hero = onboardingV2HeroBox(card.width);
      for (const count of [1, 3]) {
        const rails = onboardingV2StackLayout(count, card);
        expect(rails).toHaveLength(count);
        for (const rail of rails) {
          expect(overlapsOnboardingV2Hero(rail, hero)).toBe(false);
          expect(insideCard(rail, card)).toBe(true);
          expect(rail.height).toBeLessThanOrEqual(ONBOARDING_V2_STACK.maxRailHeight);
          expect(rail.width).toBeGreaterThan(0);
        }
      }
    },
  );

  it.each(PHONE_WIDTHS)(
    "given a %ipt phone > then the Shop and GoGoTrack art on W2 sit inside the card, clear of the Spend hero and of each other",
    (phone) => {
      const card = onboardingV2CardSize(phone);
      const hero = onboardingV2HeroBox(card.width);
      const { shop, gototrack } = onboardingV2TimelineLayout(card);
      for (const box of [shop, gototrack]) {
        expect(overlapsOnboardingV2Hero(box, hero)).toBe(false);
        expect(insideCard(box, card)).toBe(true);
        expect(box.width).toBeGreaterThan(0);
      }
      const apart =
        shop.left + shop.width <= gototrack.left ||
        gototrack.left + gototrack.width <= shop.left ||
        shop.top + shop.height <= gototrack.top ||
        gototrack.top + gototrack.height <= shop.top;
      expect(apart).toBe(true);
      // The journey rises left to right: shop low, track higher, spend top.
      expect(shop.left).toBeLessThan(gototrack.left);
      expect(gototrack.left).toBeLessThan(hero.left);
    },
  );

  it.each(PHONE_WIDTHS)(
    "given a %ipt phone > then no W2 sparkle lands on the journey art",
    (phone) => {
      const card = onboardingV2CardSize(phone);
      const { shop, gototrack } = onboardingV2TimelineLayout(card);
      for (const sparkle of ONBOARDING_V2_SPARKLES.how_it_works) {
        const cx = sparkle.x * card.width;
        const cy = sparkle.y * card.height;
        for (const box of [shop, gototrack]) {
          const inside =
            cx > box.left && cx < box.left + box.width && cy > box.top && cy < box.top + box.height;
          expect(inside, `${sparkle.x},${sparkle.y}`).toBe(false);
        }
      }
    },
  );
});

describe("onboarding v2 sparkles", () => {
  it.each(ALL_IDS)(
    "given the %s slide > then it has 5 sparkles, 8-18dp, in the shared accents only",
    (id) => {
      const sparkles = ONBOARDING_V2_SPARKLES[id];
      expect(sparkles).toHaveLength(5);
      for (const sparkle of sparkles) {
        expect(sparkle.size).toBeGreaterThanOrEqual(8);
        expect(sparkle.size).toBeLessThanOrEqual(18);
        expect(["shine", "goldLight"]).toContain(sparkle.tone);
      }
    },
  );

  it.each(PHONE_WIDTHS)(
    "given a %ipt phone > then no sparkle is drawn over the hero art",
    (phone) => {
      const card = onboardingV2CardSize(phone);
      const hero = onboardingV2HeroBox(card.width);
      for (const id of ALL_IDS) {
        for (const sparkle of ONBOARDING_V2_SPARKLES[id]) {
          const box = {
            left: sparkle.x * card.width - sparkle.size / 2,
            top: sparkle.y * card.height - sparkle.size / 2,
            width: sparkle.size,
            height: sparkle.size,
          };
          expect(overlapsOnboardingV2Hero(box, hero), `${id} ${sparkle.x},${sparkle.y}`).toBe(
            false,
          );
        }
      }
    },
  );
});

describe("onboarding v2 story progress", () => {
  it("fills finished segments, empties later ones and marks the current one", () => {
    expect([0, 1, 2].map((segment) => progressSegmentFill(segment, 1))).toEqual(
      [
        { fill: 1, current: false },
        { fill: 1, current: true },
        { fill: 0, current: false },
      ],
    );
  });

  it.each([
    ["en", "Slide 2 of 3"],
    ["th", "สไลด์ 2 จาก 3"],
    ["vi", "Slide 2 trên 3"],
  ] as const)(
    "given a %s member > then the bars announce the slide number in their language",
    (locale, expected) => {
      expect(translateCopy(ONBOARDING_V2_SLIDE_STATUS, locale, { current: 2, total: 3 })).toBe(
        expected,
      );
    },
  );

  it("given the first slide > then only the first segment is live", () => {
    expect([0, 1, 2].map((segment) => progressSegmentFill(segment, 0))).toEqual(
      [
        { fill: 1, current: true },
        { fill: 0, current: false },
        { fill: 0, current: false },
      ],
    );
  });
});

describe("onboarding payouts title", () => {
  it("given several rails > then it offers a choice; given one > then it does not", () => {
    expect(onboardingPayoutsTitle(3)).toBe(ONBOARDING_PAYOUTS_TITLE);
    expect(onboardingPayoutsTitle(2)).toBe(ONBOARDING_PAYOUTS_TITLE);
    expect(onboardingPayoutsTitle(1)).toBe(ONBOARDING_PAYOUTS_SINGLE_RAIL_TITLE);
    expect(ONBOARDING_PAYOUTS_SINGLE_RAIL_TITLE).not.toMatch(/your way|choose|choice/i);
  });

  it.each([
    ["th", "ถอนเงินคืนที่ได้รับ"],
    ["vi", "Rút hoàn tiền của bạn"],
  ] as const)(
    "given a %s member in a one-rail market > then the title is translated (draft, pending native review)",
    (locale, expected) => {
      expect(translateCopy(ONBOARDING_PAYOUTS_SINGLE_RAIL_TITLE, locale)).toBe(expected);
    },
  );
});
