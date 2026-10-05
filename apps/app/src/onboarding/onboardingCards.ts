import type { CountryPayoutRail } from "@gogocash/contracts";
import type { ImageSourcePropType } from "react-native";

import {
  ONBOARDING_BRANDS_COPY,
  ONBOARDING_GOLINK_COPY,
  WELCOME_HOOK_COPY,
  WELCOME_BRANDS_WALL_COPY,
  WELCOME_REWARDS_COPY,
  onboardingPayoutsTitle,
  type OnboardingCardCopy,
} from "@mobile/onboarding/onboardingCopy";
import {
  WELCOME_SCENE_ART,
  type WelcomeSceneArtSpec,
  type WelcomeSceneId,
} from "@mobile/onboarding/v2/onboardingV2Model";
import {
  WELCOME_GOLINK_DEMOS,
  payoutRailsForMarket,
  payoutRailsLine,
  type OnboardingBrandLogoId,
  type WelcomeHookBrandId,
  type WelcomeHookIconId,
  type WelcomeModel,
} from "@mobile/onboarding/v2/welcomeModel";
import {
  ShoppingCart,
  Storefront,
  Ticket,
  type IconComponent,
} from "@mobile/theme/icons";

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
export type OnboardingArt =
  | "cluster"
  | "stack"
  | "golink"
  | "timeline"
  | "scene";

/**
 * One v2 welcome mascot scene (owner mockup 2026-09-30), with the art's
 * intrinsic size and empty bubbles so the app can place marks on it.
 */
export type WelcomeScene = WelcomeSceneArtSpec & {
  readonly id: WelcomeSceneId;
  /** The still: under Reduce Motion, and the first frame of any loop. */
  readonly still: ImageSourcePropType;
  /**
   * Optional seamless loop, same framing as the still. Its bubbles must hold
   * still: the marks drawn on them do not move.
   */
  readonly animated: ImageSourcePropType | null;
};

/** What the app draws in one of a scene's empty bubbles. Decorative. */
export type OnboardingSceneBadge =
  | {
      readonly kind: "mark";
      readonly id: WelcomeHookBrandId;
      readonly source: ImageSourcePropType;
    }
  | {
      readonly kind: "icon";
      readonly id: WelcomeHookIconId;
      readonly icon: IconComponent;
    };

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
  /** The mascot scene for `scene` art. */
  readonly scene: WelcomeScene | null;
  /** Marks for the scene's empty bubbles, in bubble order (largest first). */
  readonly badges: readonly OnboardingSceneBadge[];
  /** Values for `{placeholders}` in the body (the brand count). */
  readonly bodyValues?: Readonly<Record<string, number>>;
  /** A short line the app draws on the art (rewards), English key. */
  readonly chip?: string;
};

type BrandLogo = OnboardingLogo & { readonly id: OnboardingBrandLogoId };

/*
 * Hand-placed rather than gridded. A grid of logos reads as a directory; an
 * offset drift reads as a catalogue bigger than one screen. Sizes vary so the
 * eye lands on the biggest first. Partner brands only: payout rails are drawn
 * as generic icons with text, never as a wallet, chain or messenger mark.
 *
 * Klook, Lazada, Shopee, Nike, Agoda and KTC are the official marks from the
 * Merchant Brands Figma set (docs/assets/brand-logos/<slug>, the art the shop
 * cards use), moved onto a transparent background for the white tile; Lazada
 * uses its stacked heart-over-wordmark arrangement. onboarding-seen.test.ts
 * names each source file and pins each hash, so replacing a mark is a
 * deliberate, reviewed change.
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
  scene: null,
  badges: [],
} as const;

/*
 * The cashback scene's bubbles are too small for a wordmark, so they take
 * icon-only cuts of three of the official marks above: pixel-exact crops of
 * each brand-<id>.webp lockup at its mark/wordmark gap, pinned in
 * onboarding-seen.test.ts like the lockups. The white disc painted in the art
 * is the badge background.
 */
const HOOK_BRAND_MARKS: Readonly<
  Record<WelcomeHookBrandId, ImageSourcePropType>
> = {
  shopee: require("../../assets/onboarding/brand-shopee-mark.webp"),
  lazada: require("../../assets/onboarding/brand-lazada-mark.webp"),
  klook: require("../../assets/onboarding/brand-klook-mark.webp"),
};

/** Brand-neutral glyphs for a market with no authored partner marks. */
const HOOK_ICONS: Readonly<Record<WelcomeHookIconId, IconComponent>> = {
  storefront: Storefront,
  cart: ShoppingCart,
  ticket: Ticket,
};

/*
 * The v2 welcome's mascot scenes: transparent art the app lays on the mint
 * band, logos, bubble marks and chip drawn by the app. PLACEHOLDER art (the
 * #3050 pack's transparent scenes) until the owner's clean exports replace
 * these files (then WELCOME_SCENE_ART is measured again); `animated` stays
 * null until each scene has a loop.
 */
const WELCOME_SCENES: Readonly<Record<WelcomeScene["id"], WelcomeScene>> = {
  cashback: {
    id: "cashback",
    still: require("../../assets/welcome/welcome-scene-cashback.webp"),
    animated: null,
    ...WELCOME_SCENE_ART.cashback,
  },
  brands: {
    id: "brands",
    still: require("../../assets/welcome/welcome-scene-brands.webp"),
    animated: null,
    ...WELCOME_SCENE_ART.brands,
  },
  rewards: {
    id: "rewards",
    still: require("../../assets/welcome/welcome-scene-rewards.webp"),
    animated: null,
    ...WELCOME_SCENE_ART.rewards,
  },
};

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

/** The v2 welcome's slides for one market, straight from `buildWelcomeModel`. */
export function welcomeCards(model: WelcomeModel): readonly OnboardingCard[] {
  return model.slides.map((slide): OnboardingCard => {
    if (slide === "hook") {
      return {
        id: "hook",
        ...WELCOME_HOOK_COPY,
        ...NO_ART,
        art: "scene",
        scene: WELCOME_SCENES.cashback,
        badges: model.hookBadges.map(
          (badge): OnboardingSceneBadge =>
            badge.kind === "brand"
              ? {
                  kind: "mark",
                  id: badge.id,
                  source: HOOK_BRAND_MARKS[badge.id],
                }
              : { kind: "icon", id: badge.id, icon: HOOK_ICONS[badge.id] },
        ),
      };
    }
    if (slide === "brands_wall") {
      const count = model.brandCountFloor;
      return {
        id: "brands_wall",
        title: WELCOME_BRANDS_WALL_COPY.title,
        body:
          count === null
            ? WELCOME_BRANDS_WALL_COPY.body
            : WELCOME_BRANDS_WALL_COPY.bodyWithCount,
        ...(count === null ? {} : { bodyValues: { count } }),
        ...NO_ART,
        art: "scene",
        scene: WELCOME_SCENES.brands,
        logos: model.logoIds.flatMap((id) => brandLogo(id) ?? []),
      };
    }
    return {
      id: "rewards",
      title: WELCOME_REWARDS_COPY.title,
      body: model.questsLive
        ? WELCOME_REWARDS_COPY.bodyWithQuests
        : WELCOME_REWARDS_COPY.body,
      ...NO_ART,
      art: "scene",
      scene: WELCOME_SCENES.rewards,
      chip: WELCOME_REWARDS_COPY.chip,
    };
  });
}
