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
  /**
   * Brand or payout mark, trimmed to its ink and bundled as WebP. Absent on a
   * payout pill that is typeset instead (see `wordmark`).
   */
  readonly source?: ImageSourcePropType;
  /**
   * Payout pills only: the rail's name, drawn as text where no licensed mark
   * is bundled. PromptPay is the one case today.
   */
  readonly wordmark?: string;
  /** Announced by screen readers; the mark itself carries no text. */
  readonly label: string;
  /** Position inside the collage, as a fraction of the stage (0-1). */
  readonly x: number;
  readonly y: number;
  /** Relative chip size; the stage scales it to the viewport. */
  readonly scale: number;
};

/**
 * How a card draws its subject.
 *
 * `cluster` scatters circular marks off-grid — a lattice reads as a directory,
 * which undersells "220+". `stack` is the deck's treatment for payout rails:
 * white pills of differing widths, staggered, so the eye runs down them.
 * `golink` has no third-party marks at all and draws the result instead.
 */
export type OnboardingArt = "cluster" | "stack" | "golink";

export type OnboardingCard = OnboardingCardCopy & {
  readonly art: OnboardingArt;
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
    x: 0.245,
    y: 0.367,
    scale: 1.22,
  },
  {
    id: "lazada",
    source: require("../../assets/onboarding/brand-lazada.webp"),
    label: "Lazada",
    x: 0.776,
    y: 0.642,
    scale: 1.08,
  },
  {
    id: "agoda",
    source: require("../../assets/onboarding/brand-agoda.webp"),
    label: "Agoda",
    x: 0.7,
    y: 0.987,
    scale: 0.96,
  },
  {
    id: "klook",
    source: require("../../assets/onboarding/brand-klook.webp"),
    label: "Klook",
    x: 0.754,
    y: 0.057,
    scale: 1.16,
  },
  {
    id: "nike",
    source: require("../../assets/onboarding/brand-nike.webp"),
    label: "Nike",
    x: 0.995,
    y: 0.961,
    scale: 0.84,
  },
  {
    id: "samsung",
    source: require("../../assets/onboarding/brand-samsung.webp"),
    label: "Samsung",
    x: 0.076,
    y: 0.775,
    scale: 1.0,
  },
  {
    id: "ktc",
    source: require("../../assets/onboarding/brand-ktc.webp"),
    label: "KTC",
    x: 0.409,
    y: 0.09,
    scale: 0.84,
  },
  {
    id: "udemy",
    source: require("../../assets/onboarding/brand-udemy.webp"),
    label: "Udemy",
    x: 0.008,
    y: 0.001,
    scale: 0.76,
  },
  {
    id: "hotels",
    source: require("../../assets/onboarding/brand-hotels.webp"),
    label: "Hotels.com",
    x: 0.454,
    y: 0.748,
    scale: 0.92,
  },
];

const PAYOUT_LOGOS: readonly OnboardingLogo[] = [
  {
    // The rail Thai members actually withdraw to (`resolvePayoutMethodTabs`).
    // No licensed PromptPay mark is bundled, so the pill spells the name.
    id: "promptpay",
    wordmark: "PromptPay",
    label: "PromptPay",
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

const ART_BY_CARD: Record<
  string,
  { art: OnboardingArt; logos: readonly OnboardingLogo[] }
> = {
  brands: { art: "cluster", logos: BRAND_LOGOS },
  payouts: { art: "stack", logos: PAYOUT_LOGOS },
  // GoGoLink shows the act of pasting a link, not other people's marks.
  golink: { art: "golink", logos: [] },
};

export const ONBOARDING_CARDS: readonly OnboardingCard[] =
  ONBOARDING_CARD_COPY.map((card) => ({
    ...card,
    ...(ART_BY_CARD[card.id] ?? { art: "golink" as const, logos: [] }),
  }));
