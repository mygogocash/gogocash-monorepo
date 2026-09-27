import {
  COMPILED_COUNTRIES,
  parseIso2,
  type CountryPayoutRail,
  type CountryRecord,
} from "@gogocash/contracts";

import {
  PAYOUT_RAIL_LINES,
  type WelcomeSlideId,
} from "@mobile/onboarding/onboardingCopy";

/*
 * Welcome 2.0 (Welcome & Get started brief §4.1, §6) as pure data: from the
 * member's market to what each slide may claim. No React and no artwork, so
 * welcomeModel.test.ts measures every rule on node.
 *
 * The doctrine is fail closed. A market nobody authored gets fewer claims,
 * never another market's: no logo wall, no rails sentence, no GoGoLink demo.
 */

/**
 * Every partner mark bundled under assets/onboarding. `onboardingCards.ts`
 * holds the `require()`s; welcomeModel.test.ts checks the two lists match.
 */
export const ONBOARDING_BRAND_LOGO_IDS = [
  "shopee",
  "lazada",
  "agoda",
  "klook",
  "nike",
  "samsung",
  "ktc",
  "udemy",
  "hotels",
] as const;
export type OnboardingBrandLogoId = (typeof ONBOARDING_BRAND_LOGO_IDS)[number];

/**
 * The W1 logo wall per market. Thailand only for now (D9): KTC is a Thai card
 * issuer and nobody has checked the rest against another market's catalogue.
 * A market without an entry shows the hero art alone.
 */
export const WELCOME_LOGO_SETS: Readonly<
  Record<string, readonly OnboardingBrandLogoId[]>
> = {
  TH: ONBOARDING_BRAND_LOGO_IDS,
};

export type WelcomeGoLinkDemo = {
  /** Shown truncated in the mock paste field. Never opened. */
  readonly url: string;
  readonly brandId: OnboardingBrandLogoId;
};

/**
 * The W3 mock link per market. It names a real store's domain, so it must be
 * the member's own market's store: the GoGoLink slide is left out where none
 * is authored, even when GoGoLink is live there.
 */
export const WELCOME_GOLINK_DEMOS: Readonly<Record<string, WelcomeGoLinkDemo>> =
  {
    TH: { url: "https://shopee.co.th/…", brandId: "shopee" },
  };

export type WelcomeModel = {
  /** ISO-2, or undefined for a region with no country (SEA) or none at all. */
  readonly market: string | undefined;
  readonly slides: readonly WelcomeSlideId[];
  readonly logoIds: readonly OnboardingBrandLogoId[];
  readonly rails: readonly CountryPayoutRail[];
  /** English catalogue key for W2's withdraw line, or null to omit it. */
  readonly railsLine: string | null;
  readonly golinkDemo: WelcomeGoLinkDemo | null;
};

/**
 * The market's payout rails from the compiled registry, in registry order.
 *
 * Only compiled payout markets count. Identity tenants (ID, SG, MY, MM) carry
 * a crypto rail in the registry but are not payout markets yet, so they get
 * nothing, like any browse region.
 */
export function payoutRailsForMarket(
  market: string | null | undefined,
  countries: readonly CountryRecord[] = COMPILED_COUNTRIES,
): readonly CountryPayoutRail[] {
  const code = parseIso2(market);
  if (!code) return [];
  return countries.find((country) => country.iso2 === code)?.payout_rails ?? [];
}

/** The authored sentence for exactly this set of rails, in any order. */
export function payoutRailsLine(
  rails: readonly CountryPayoutRail[],
): string | null {
  if (rails.length === 0) return null;
  const wanted = new Set(rails);
  const match = PAYOUT_RAIL_LINES.find(
    (entry) =>
      entry.rails.length === wanted.size &&
      entry.rails.every((rail) => wanted.has(rail)),
  );
  return match?.line ?? null;
}

export function buildWelcomeModel(input: {
  readonly market: string | null | undefined;
  /**
   * `feature.golink` resolves to enabled for the market (chrome "live" and no
   * store kill switch). "Soon" is not live: the slide would promise a
   * feature the member cannot use.
   */
  readonly golinkEnabled: boolean;
}): WelcomeModel {
  const market = parseIso2(input.market);
  const rails = payoutRailsForMarket(market);
  const demo = market ? WELCOME_GOLINK_DEMOS[market] : undefined;
  const golinkDemo = input.golinkEnabled && demo ? demo : null;
  return {
    market,
    slides: golinkDemo
      ? ["hook", "how_it_works", "golink"]
      : ["hook", "how_it_works"],
    logoIds: market ? (WELCOME_LOGO_SETS[market] ?? []) : [],
    rails,
    railsLine: payoutRailsLine(rails),
    golinkDemo,
  };
}

export type WelcomePagerMove = "increment" | "decrement" | number;

/**
 * Where a pager move lands: the screen reader's swipe up/down (adjustable
 * increment/decrement), a tap on the art's left or right third, or a tap on a
 * story segment (its index). It stops at both ends: nothing wraps, and the
 * last slide never finishes by itself (Get started is the only way on).
 */
export function welcomePagerTarget(
  current: number,
  move: WelcomePagerMove,
  count: number,
): number {
  const last = Math.max(0, count - 1);
  const from = Math.min(Math.max(0, current), last);
  const target =
    move === "increment" ? from + 1 : move === "decrement" ? from - 1 : move;
  return Math.min(Math.max(0, target), last);
}
