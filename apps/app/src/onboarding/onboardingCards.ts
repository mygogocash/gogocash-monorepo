import type { ImageSourcePropType } from "react-native";

import {
  ONBOARDING_CARD_COPY,
  type OnboardingCardCopy,
} from "@mobile/onboarding/onboardingCopy";

/**
 * The artwork half of the three first-launch cards.
 *
 * Split from `onboardingCopy.ts` because these `require()` bundled WebP logos,
 * which the node test environment cannot parse — the copy module stays
 * importable from a plain unit test, this one is only reached from the screen.
 */
export type OnboardingLogo = {
  /** Stable id: the testID suffix and the React key. */
  readonly id: string;
  /** Brand or payout mark, trimmed to its ink and bundled as WebP. */
  readonly source: ImageSourcePropType;
  /** Announced by screen readers; the mark itself carries no text. */
  readonly label: string;
  /** Position inside the collage, as a fraction of the stage (0-1). */
  readonly x: number;
  readonly y: number;
  /** Relative chip size; the stage scales it to the viewport. */
  readonly scale: number;
};

export type OnboardingCard = OnboardingCardCopy & {
  readonly logos: readonly OnboardingLogo[];
};

/*
 * Hand-placed rather than gridded. A grid of logos reads as a directory; an
 * offset drift reads as "there are more of these than we can show", which is
 * the actual claim. Sizes vary so the eye lands on the biggest first.
 */
const BRAND_LOGOS: readonly OnboardingLogo[] = [
  {
    id: "shopee",
    source: require("../../assets/onboarding/brand-shopee.webp"),
    label: "Shopee",
    x: 0.02,
    y: 0.0,
    scale: 1.1,
  },
  {
    id: "lazada",
    source: require("../../assets/onboarding/brand-lazada.webp"),
    label: "Lazada",
    x: 0.52,
    y: 0.06,
    scale: 1.0,
  },
  {
    id: "agoda",
    source: require("../../assets/onboarding/brand-agoda.webp"),
    label: "Agoda",
    x: 0.0,
    y: 0.5,
    scale: 1.0,
  },
  {
    id: "klook",
    source: require("../../assets/onboarding/brand-klook.webp"),
    label: "Klook",
    x: 0.51,
    y: 0.47,
    scale: 1.15,
  },
  {
    id: "nike",
    source: require("../../assets/onboarding/brand-nike.webp"),
    label: "Nike",
    x: 0.98,
    y: 0.01,
    scale: 0.9,
  },
  {
    id: "samsung",
    source: require("../../assets/onboarding/brand-samsung.webp"),
    label: "Samsung",
    x: 0.05,
    y: 1.0,
    scale: 1.0,
  },
  {
    id: "ktc",
    source: require("../../assets/onboarding/brand-ktc.webp"),
    label: "KTC",
    x: 1.0,
    y: 0.52,
    scale: 0.9,
  },
  {
    id: "udemy",
    source: require("../../assets/onboarding/brand-udemy.webp"),
    label: "Udemy",
    x: 0.96,
    y: 1.0,
    scale: 0.95,
  },
  {
    id: "hotels",
    source: require("../../assets/onboarding/brand-hotels.webp"),
    label: "Hotels.com",
    x: 0.52,
    y: 0.97,
    scale: 0.95,
  },
];

const PAYOUT_LOGOS: readonly OnboardingLogo[] = [
  {
    id: "linepay",
    source: require("../../assets/onboarding/payout-linepay.webp"),
    label: "LINE Pay",
    x: 0.04,
    y: 0.04,
    scale: 1.05,
  },
  {
    id: "base",
    source: require("../../assets/onboarding/payout-base.webp"),
    label: "Base",
    x: 0.96,
    y: 0.0,
    scale: 0.95,
  },
  {
    id: "metamask",
    source: require("../../assets/onboarding/payout-metamask.webp"),
    label: "MetaMask",
    x: 0.0,
    y: 0.6,
    scale: 1.05,
  },
  {
    id: "world",
    source: require("../../assets/onboarding/payout-world.webp"),
    label: "World",
    x: 1.0,
    y: 0.58,
    scale: 0.95,
  },
  {
    id: "telegram",
    source: require("../../assets/onboarding/payout-telegram.webp"),
    label: "Telegram",
    x: 0.5,
    y: 1.0,
    scale: 1.0,
  },
];

const LOGOS_BY_CARD: Record<string, readonly OnboardingLogo[]> = {
  brands: BRAND_LOGOS,
  payouts: PAYOUT_LOGOS,
  // GoGoLink shows the act of pasting a link, not other people's marks.
  golink: [],
};

export const ONBOARDING_CARDS: readonly OnboardingCard[] =
  ONBOARDING_CARD_COPY.map((card) => ({
    ...card,
    logos: LOGOS_BY_CARD[card.id] ?? [],
  }));
