import type { SparkleSpec } from "@mobile/components/v2/SparkleField";
import type { OnboardingCardId } from "@mobile/onboarding/onboardingCopy";
import { lightColors } from "@mobile/theme/colorPalettes";
import {
  getServiceTone,
  mixHex,
  SERVICE_ART_ACCENTS,
  type ServiceToneId,
} from "@mobile/theme/serviceColors";

/*
 * The v2 (Gojek story-intro) onboarding, as pure data: no React, so every
 * colour and proportion here is measured by onboarding-v2-model.test.ts.
 *
 * Gojek paints each intro slide in one saturated service colour, slightly
 * darker at the bottom, with a lighter card of the same hue holding the
 * illustration. GoGoCash borrows the pattern, not the colours: each card takes
 * the hue of the service it is about (Shop, Spend, GoLink) from serviceColors.
 *
 * Story surfaces are theme-invariant, like Gojek's: every stop is built from
 * the LIGHT service tone, so dark mode shows the same slides.
 */

/** Which service hue and which illustrated service art each card borrows. */
export const ONBOARDING_V2_TONE: Readonly<
  Record<
    OnboardingCardId,
    { readonly toneId: ServiceToneId; readonly heroArtId: ServiceToneId }
  >
> = {
  brands: { toneId: "shop", heroArtId: "shop" },
  payouts: { toneId: "spend", heroArtId: "spend" },
  golink: { toneId: "golink", heroArtId: "golink" },
};

export type OnboardingV2Palette = {
  /** Top stop of the full-screen slide gradient. */
  readonly top: string;
  /** Bottom stop: the same hue, deeper. */
  readonly bottom: string;
  /** The illustration card: the top stop lifted toward white. */
  readonly cardFill: string;
  /** Title, body and Skip. Full opacity: dimming it would cut contrast. */
  readonly text: string;
  readonly ctaFill: string;
  readonly ctaLabel: string;
};

const LIGHT_TONE_SOURCE = { isDark: false } as const;

/**
 * One slide's colours. White text clears 4.5:1 on both stops of every slide
 * (the lowest is brands/top at about 5.1:1). The Next pill is white, labelled
 * in the slide's own bottom stop. The last slide's Start earning pill is
 * Gojek's pale-mint final CTA (#D8F8EF with #005D46, 7.01:1).
 */
export function onboardingV2Palette(
  id: OnboardingCardId,
  isLast: boolean,
): OnboardingV2Palette {
  const { solid } = getServiceTone(
    LIGHT_TONE_SOURCE,
    ONBOARDING_V2_TONE[id].toneId,
  );
  const top = mixHex(solid, SERVICE_ART_ACCENTS.depth, 0.2);
  const bottom = mixHex(solid, SERVICE_ART_ACCENTS.depth, 0.36);
  return {
    top,
    bottom,
    cardFill: mixHex(top, SERVICE_ART_ACCENTS.shine, 0.22),
    text: SERVICE_ART_ACCENTS.shine,
    ctaFill: isLast ? lightColors.primarySoft : SERVICE_ART_ACCENTS.shine,
    ctaLabel: isLast ? lightColors.accent : bottom,
  };
}

/** Gojek's story card: big soft corners, wide and short, art breaking out. */
export const ONBOARDING_V2_CARD = {
  radius: 32,
  /** height = width x aspect */
  aspect: 0.66,
  maxWidth: 340,
  /** Page edge to card edge, each side. */
  sideInset: 32,
  /** How far the hero art rises above the card's top edge. */
  breakout: 20,
  /** Hero art box as a fraction of the card width. */
  heroArtScale: 0.4,
  /** Inset of the hero art from the card's right edge. */
  heroRightInset: 12,
  /** Clear space kept between the hero's box and any slide content. */
  heroClearance: 4,
  /** Cluster chip diameter as a fraction of the card height, before scale. */
  logoUnit: 0.3,
} as const;

/** A box in the card's own coordinates (dp), origin at its top-left corner. */
export type OnboardingV2Box = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

/**
 * The hero art's box: a square in the card's top-right corner that rises
 * `breakout` above the top edge. Slide content keeps out of it (plus
 * `heroClearance`), because the hero is painted first and anything drawn
 * over it slices the illustration.
 */
export function onboardingV2HeroBox(cardWidth: number): OnboardingV2Box {
  const size = Math.round(cardWidth * ONBOARDING_V2_CARD.heroArtScale);
  return {
    left: cardWidth - ONBOARDING_V2_CARD.heroRightInset - size,
    top: -ONBOARDING_V2_CARD.breakout,
    width: size,
    height: size,
  };
}

/** True when `box` comes within `heroClearance` of the hero's box. */
export function overlapsOnboardingV2Hero(
  box: OnboardingV2Box,
  hero: OnboardingV2Box,
): boolean {
  const gap = ONBOARDING_V2_CARD.heroClearance;
  return (
    box.left < hero.left + hero.width + gap &&
    box.left + box.width > hero.left - gap &&
    box.top < hero.top + hero.height + gap &&
    box.top + box.height > hero.top - gap
  );
}

type CardSize = { readonly width: number; readonly height: number };

/** One brand mark as the shared card data describes it (fractions of the stage). */
export type OnboardingV2ClusterLogo = {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
};

/*
 * Where each brand chip sits on the v2 card, in the shared data's units (a
 * fraction of the travel left once the chip is placed, so 0 and 1 are flush
 * with the card's edges). The shared positions were drawn for the legacy
 * stage, which has no hero: mapped onto this card, Klook and Lazada landed on
 * the hero's box and sliced it. These are the nearest positions that keep all
 * nine chips clear of the hero and inside the card, with no mark hidden behind
 * another, on a 320pt, 390pt and 430pt phone
 * (onboarding-v2-screen.render.test.tsx measures all three). A chip without an entry keeps its shared position and is moved
 * out of the hero's way by `clearOnboardingV2Hero`.
 */
export const ONBOARDING_V2_CLUSTER_PLACEMENT: Readonly<
  Record<string, { readonly x: number; readonly y: number }>
> = {
  shopee: { x: 0.177, y: 0.402 },
  lazada: { x: 0.604, y: 0.792 },
  agoda: { x: 0.801, y: 1 },
  klook: { x: 0.402, y: 0.044 },
  nike: { x: 1, y: 0.955 },
  samsung: { x: 0.042, y: 0.803 },
  ktc: { x: 0.189, y: 0.009 },
  udemy: { x: 0.008, y: 0 },
  hotels: { x: 0.36, y: 0.761 },
};

/**
 * Moves a box that would cover the hero to whichever side needs the shorter
 * move, to the hero's left or below it, as long as the box still fits in the
 * card. A box that fits neither way is returned as it was.
 */
export function clearOnboardingV2Hero(
  box: OnboardingV2Box,
  card: CardSize,
): OnboardingV2Box {
  const hero = onboardingV2HeroBox(card.width);
  if (!overlapsOnboardingV2Hero(box, hero)) return box;
  const gap = ONBOARDING_V2_CARD.heroClearance;
  const left = hero.left - gap - box.width;
  const top = hero.top + hero.height + gap;
  const moves: OnboardingV2Box[] = [];
  if (left >= 0) moves.push({ ...box, left });
  if (top + box.height <= card.height) moves.push({ ...box, top });
  const travel = (move: OnboardingV2Box) =>
    Math.abs(move.left - box.left) + Math.abs(move.top - box.top);
  return moves.sort((a, b) => travel(a) - travel(b))[0] ?? box;
}

/** Each brand chip's box (width = height = diameter), in logo order. */
export function onboardingV2ClusterLayout(
  logos: readonly OnboardingV2ClusterLogo[],
  card: CardSize,
): OnboardingV2Box[] {
  return logos.map((logo) => {
    const diameter = card.height * ONBOARDING_V2_CARD.logoUnit * logo.scale;
    const place = ONBOARDING_V2_CLUSTER_PLACEMENT[logo.id] ?? logo;
    return clearOnboardingV2Hero(
      {
        left: place.x * (card.width - diameter),
        top: place.y * (card.height - diameter),
        width: diameter,
        height: diameter,
      },
      card,
    );
  });
}

/** Payout rails: card padding, gap between rails, and the widths they alternate. */
export const ONBOARDING_V2_STACK = {
  padding: 14,
  gap: 6,
  widths: [0.78, 0.62],
} as const;

/**
 * Payout rails as boxes: white pills of alternating width and side, sized so
 * all of them fit the card's height. A rail level with the hero only spans the
 * room to the hero's left; it keeps its share of that room, so the stagger
 * survives beside the hero while the rails below run the full width.
 */
export function onboardingV2StackLayout(
  count: number,
  card: CardSize,
): OnboardingV2Box[] {
  const { gap, padding, widths } = ONBOARDING_V2_STACK;
  const hero = onboardingV2HeroBox(card.width);
  const inner = Math.max(0, card.width - padding * 2);
  const besideHero = Math.max(
    0,
    hero.left - ONBOARDING_V2_CARD.heroClearance - padding,
  );
  const railHeight =
    count > 0
      ? Math.max(0, (card.height - padding * 2 - gap * (count - 1)) / count)
      : 0;
  return Array.from({ length: count }, (_, index) => {
    const top = padding + index * (railHeight + gap);
    const share = widths[index % 2];
    const levelWithHero = overlapsOnboardingV2Hero(
      { left: padding, top, width: inner, height: railHeight },
      hero,
    );
    const room = levelWithHero ? besideHero : inner;
    // share / widths[0] first: the widest rail is exactly `room`, not a
    // rounding error past it into the hero's clearance.
    const width = Math.min(inner * share, room * (share / widths[0]));
    const alignEnd = index % 2 === 1;
    return {
      left: padding + (alignEnd ? room - width : 0),
      top,
      width,
      height: railHeight,
    };
  });
}

/**
 * What the story bars announce after the slide title: "Slide 2 of 3". English
 * and the catalogue key at once (packages/i18n `shopPromoCarouselSlideStatus`,
 * with th and vi); onboarding-v2-model.test.ts checks both resolve.
 */
export const ONBOARDING_V2_SLIDE_STATUS = "Slide {current} of {total}";

/** The page column never grows past this on a tablet; it centres instead. */
export const ONBOARDING_V2_COLUMN_MAX = 480;

export function onboardingV2CardSize(columnWidth: number): {
  readonly width: number;
  readonly height: number;
} {
  const width = Math.max(
    0,
    Math.min(
      columnWidth - ONBOARDING_V2_CARD.sideInset * 2,
      ONBOARDING_V2_CARD.maxWidth,
    ),
  );
  return { width, height: Math.round(width * ONBOARDING_V2_CARD.aspect) };
}

/*
 * Five sparkles per slide, as fractions of the card box. Values a little past
 * 0 or 1 sit just outside the card, the way Gojek's white four-point stars
 * float around its illustration. Placed clear of the top-right corner, where
 * the hero art already breaks the frame.
 */
export const ONBOARDING_V2_SPARKLES: Readonly<
  Record<OnboardingCardId, readonly SparkleSpec[]>
> = {
  brands: [
    { x: -0.05, y: 0.18, size: 14, tone: "shine" },
    { x: 0.1, y: -0.09, size: 9, tone: "goldLight" },
    { x: 0.42, y: 1.08, size: 12, tone: "shine" },
    { x: 1.05, y: 0.78, size: 16, tone: "goldLight" },
    // In the gap under the hero, clear of every chip at 320-430pt.
    { x: 0.83, y: 0.62, size: 8, tone: "shine" },
  ],
  payouts: [
    { x: -0.06, y: 0.62, size: 16, tone: "goldLight" },
    { x: 0.18, y: -0.08, size: 10, tone: "shine" },
    { x: 0.7, y: 1.07, size: 13, tone: "shine" },
    { x: 1.04, y: 0.9, size: 9, tone: "goldLight" },
    { x: 0.5, y: 0.2, size: 8, tone: "shine" },
  ],
  golink: [
    { x: -0.05, y: 0.3, size: 12, tone: "shine" },
    { x: 0.26, y: -0.1, size: 16, tone: "goldLight" },
    { x: 0.12, y: 1.06, size: 9, tone: "goldLight" },
    { x: 1.05, y: 0.68, size: 14, tone: "shine" },
    { x: 0.46, y: 0.16, size: 8, tone: "shine" },
  ],
};

export type ProgressSegmentState = {
  /** Where the segment settles: 1 is full, 0 is empty. */
  readonly fill: 0 | 1;
  /** The slide on screen: its segment fills from empty when it arrives. */
  readonly current: boolean;
};

/** Story progress: finished slides full, later ones empty, the current one filling. */
export function progressSegmentFill(
  segment: number,
  active: number,
): ProgressSegmentState {
  if (segment < active) return { fill: 1, current: false };
  if (segment > active) return { fill: 0, current: false };
  return { fill: 1, current: true };
}
