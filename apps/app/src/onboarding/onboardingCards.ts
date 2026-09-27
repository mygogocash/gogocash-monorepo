import type { CountryPayoutRail } from "@gogocash/contracts";
import type { ImageSourcePropType } from "react-native";

import {
  ONBOARDING_BRANDS_COPY,
  ONBOARDING_GOLINK_COPY,
  WELCOME_HOOK_COPY,
  WELCOME_HOW_IT_WORKS_TITLE,
  onboardingPayoutsTitle,
  type OnboardingCardCopy,
} from "@mobile/onboarding/onboardingCopy";
import {
  WELCOME_GOLINK_DEMOS,
  payoutRailsForMarket,
  payoutRailsLine,
  type OnboardingBrandLogoId,
  type WelcomeModel,
} from "@mobile/onboarding/v2/welcomeModel";

/**
 * The artwork half of the onboarding cards.
 *
 * Split from `onboardingCopy.ts` because these `require()` bundled WebP logos,
 * which the node test environment cannot parse. The copy module stays
 * importable from a plain unit test; this one is only reached from the route.
 */
export type OnboardingLogo = {
  /** Stable id: the testID suffix and the React key. */
  readonly id: string;
  /** Partner brand mark, trimmed to its ink and bundled as WebP. */
  readonly source: ImageSourcePropType;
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
 * `cluster` scatters circular brand marks off-grid: a lattice reads as a
 * directory. `stack` is the payout rails, as white pills of differing widths
 * with a generic icon and the rail's name. `golink` draws the result of a
 * pasted link. `timeline` is W2's decorative journey (shop, track, spend).
 */
export type OnboardingArt = "cluster" | "stack" | "golink" | "timeline";

export type OnboardingGoLinkDemo = {
  readonly url: string;
  readonly brand: OnboardingLogo;
};

export type OnboardingCard = OnboardingCardCopy & {
  readonly art: OnboardingArt;
  readonly logos: readonly OnboardingLogo[];
  /** Payout rails for `stack`, from the market's registry row. */
  readonly rails: readonly CountryPayoutRail[];
  /** W2's withdraw line (English key), drawn under the steps. */
  readonly railsLine: string | null;
  /** The mock pasted link for `golink`. */
  readonly golinkDemo: OnboardingGoLinkDemo | null;
};

type BrandLogo = OnboardingLogo & { readonly id: OnboardingBrandLogoId };

/*
 * Hand-placed rather than gridded. A grid of logos reads as a directory; an
 * offset drift reads as a catalogue bigger than one screen. Sizes vary so the
 * eye lands on the biggest first. Partner brands only: payout rails are drawn
 * as generic icons with text, never as a wallet, chain or messenger mark.
 */
const BRAND_LOGOS: readonly BrandLogo[] = [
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

function brandLogo(id: OnboardingBrandLogoId): BrandLogo | undefined {
  return BRAND_LOGOS.find((logo) => logo.id === id);
}

/** The Thai GoGoLink demo today's cards have always drawn. */
function thaiGoLinkDemo(): OnboardingGoLinkDemo | null {
  const demo = WELCOME_GOLINK_DEMOS.TH;
  const brand = demo ? brandLogo(demo.brandId) : undefined;
  return demo && brand ? { url: demo.url, brand } : null;
}

const NO_ART = {
  logos: [],
  rails: [],
  railsLine: null,
  golinkDemo: null,
} as const;

/**
 * Today's three cards (`feature.welcome_v2` Off), with the product-truth
 * hotfix: no hand-written brand count, and the payouts card shows the
 * market's registry rails as text instead of five wallet, chain and messenger marks
 * that were never payout rails. A market with no compiled rails gets no
 * payouts card rather than a guess. Everything else is as it was, including
 * the Thai GoGoLink demo.
 */
export function legacyOnboardingCards(
  market: string | null | undefined,
): readonly OnboardingCard[] {
  const rails = payoutRailsForMarket(market);
  const railsLine = payoutRailsLine(rails);
  const cards: OnboardingCard[] = [
    {
      id: "brands",
      ...ONBOARDING_BRANDS_COPY,
      ...NO_ART,
      art: "cluster",
      logos: BRAND_LOGOS,
    },
  ];
  if (railsLine) {
    cards.push({
      id: "payouts",
      // "Get paid your way" only where there is a choice to make.
      title: onboardingPayoutsTitle(rails.length),
      body: railsLine,
      ...NO_ART,
      art: "stack",
      rails,
    });
  }
  cards.push({
    id: "golink",
    ...ONBOARDING_GOLINK_COPY,
    ...NO_ART,
    art: "golink",
    golinkDemo: thaiGoLinkDemo(),
  });
  return cards;
}

/** Welcome 2.0's slides for one market, straight from `buildWelcomeModel`. */
export function welcomeCards(model: WelcomeModel): readonly OnboardingCard[] {
  return model.slides.map((slide): OnboardingCard => {
    if (slide === "hook") {
      return {
        id: "hook",
        ...WELCOME_HOOK_COPY,
        ...NO_ART,
        art: "cluster",
        logos: model.logoIds.flatMap((id) => brandLogo(id) ?? []),
      };
    }
    if (slide === "how_it_works") {
      return {
        id: "how_it_works",
        title: WELCOME_HOW_IT_WORKS_TITLE,
        body: "",
        ...NO_ART,
        art: "timeline",
        rails: model.rails,
        railsLine: model.railsLine,
      };
    }
    const brand = model.golinkDemo
      ? brandLogo(model.golinkDemo.brandId)
      : undefined;
    return {
      id: "golink",
      ...ONBOARDING_GOLINK_COPY,
      ...NO_ART,
      art: "golink",
      golinkDemo:
        model.golinkDemo && brand ? { url: model.golinkDemo.url, brand } : null,
    };
  });
}
