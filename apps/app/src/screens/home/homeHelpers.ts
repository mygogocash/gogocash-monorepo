import { type ImageSourcePropType, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";

import { type HomeHeroBanner } from "@mobile/account/homeBannerResource";
import {
  fitBrandCardColumns,
  getBrandCardLargeHeight,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { resolveHeroBannerRemoteImageSource } from "@mobile/lib/heroBannerImage";
import {
  getCarouselActiveIndex,
  getTopBrandHref,
  mobileShellLayout,
} from "@mobile/design/webDesignParity";

import { heroBannerAssets } from "./homeAssets";
import { type CompactBrandLogoOfferCardProps, type HomeLayoutMetrics, type TopBrandCardProps } from "./homeTypes";

export function resolveHeroBannerImageSource(
  banner: HomeHeroBanner,
): ImageSourcePropType | undefined {
  if (banner.imageUri) {
    return resolveHeroBannerRemoteImageSource(banner.imageUri);
  }

  return banner.asset ? heroBannerAssets[banner.asset] : undefined;
}

export function brandHref(brand: string) {
  return getTopBrandHref(brand);
}

/**
 * Arrange the saved admin sequence into the visual columns of a multi-row rail
 * without transposing its reading order. The renderer uses one vertical View
 * per column, so a direct chunk of two cards makes positions 1 and 2 share the
 * first column. This adapter makes positions 1..N appear left-to-right on the
 * first row, then continues with the next row.
 */
export function arrangeTopBrandCardsRowMajor(
  cards: readonly TopBrandCardProps[],
  rowCount: number,
) {
  const rows = Math.max(1, Math.floor(rowCount));
  const columnCount = Math.ceil(cards.length / rows);
  const columns: TopBrandCardProps[][] = [];

  for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
    const column: TopBrandCardProps[] = [];
    for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
      const card = cards[rowIndex * columnCount + columnIndex];
      if (card) column.push(card);
    }
    columns.push(column);
  }

  return columns;
}

export function chunkCompactBrandCards(
  cards: readonly CompactBrandLogoOfferCardProps[],
  pageSize: number
) {
  const promoPages: CompactBrandLogoOfferCardProps[][] = [];

  for (let index = 0; index < cards.length; index += pageSize) {
    promoPages.push(cards.slice(index, index + pageSize));
  }

  return promoPages;
}

const ONE_ROW_PROMO_SECTION_IDS = new Set(["travel", "makeup"]);
const ONE_ROW_PROMO_MAX_CARDS = 16;

// Founder request 2026-07-23: the Trending rail served ~20 backend cards across a
// multi-page pager / long horizontal rail. Cap it to exactly two rows per breakpoint —
// columns-per-row (6 desktop / 4 tablet / 2 mobile) x topBrandRowsPerPage — so it fills a
// single on-screen page; the overflow stays reachable via the section's "View all" link.
// Capping here (not at the render) means layoutMode, page size, columns and the grid all
// read the same trimmed list.
const TWO_ROW_PROMO_SECTION_ID = "trending";

export function getPromoSectionCards(
  sectionId: string,
  cards: readonly CompactBrandLogoOfferCardProps[],
  homeLayout: HomeLayoutMetrics
) {
  if (ONE_ROW_PROMO_SECTION_IDS.has(sectionId)) {
    return cards.slice(0, ONE_ROW_PROMO_MAX_CARDS);
  }
  if (sectionId === TWO_ROW_PROMO_SECTION_ID) {
    return cards.slice(
      0,
      homeLayout.topBrandDesignColumns * homeLayout.topBrandRowsPerPage
    );
  }
  return cards;
}

export type HomeCarouselLayoutMode = "pager" | "scroll" | "grid";

// Founder feedback 2026-07-11: mobile rails snapped by a whole 8-column group
// (~4 screens wide) and a 4-card section hid half its cards behind a swipe.
// Mobile sections whose cards all fit render a static 2-column grid; longer
// rails free-scroll with natural momentum. Desktop keeps the web-parity pager.
const PROMO_GRID_MAX_CARDS = 4;

export function getPromoSectionLayoutMode(
  isDesktop: boolean,
  cardCount: number,
): HomeCarouselLayoutMode {
  if (isDesktop) {
    return "pager";
  }
  return cardCount <= PROMO_GRID_MAX_CARDS ? "grid" : "scroll";
}

/**
 * Top Brands is the one home rail that expands fully down the phone page.
 * Tablet keeps the adaptive grid/rail behavior and desktop keeps the pager.
 */
export function getTopBrandSectionLayoutMode(
  homeLayout: Pick<HomeLayoutMetrics, "designVersion" | "isDesktop">,
  cardCount: number,
): HomeCarouselLayoutMode {
  if (homeLayout.designVersion === "mobile") {
    return "grid";
  }

  return getPromoSectionLayoutMode(homeLayout.isDesktop, cardCount);
}

/**
 * Phone Top Brands uses the full home content frame rather than the peek-rail frame.
 * This keeps two large cards above their measured legibility floor on normal phones;
 * a very narrow phone falls back to one centered large card without reintroducing
 * horizontal scrolling.
 */
export function getTopBrandGridMetrics(
  homeLayout: Pick<
    HomeLayoutMetrics,
    | "brandSectionFrameWidth"
    | "contentWidth"
    | "designVersion"
    | "topBrandCardHeight"
    | "topBrandCardWidth"
    | "topBrandGap"
  >,
) {
  if (homeLayout.designVersion !== "mobile") {
    return {
      cardHeight: homeLayout.topBrandCardHeight,
      cardWidth: getPromoGridCardWidth(
        homeLayout.brandSectionFrameWidth,
        homeLayout.topBrandGap,
      ),
      columns: 2,
      frameWidth: undefined,
    };
  }

  // The mobile home sheet uses 24px page padding, while `contentWidth` is
  // calculated from the shared 16px shell inset. Remove that 16px difference so
  // these metrics match the grid's real rendered width.
  const gridFrameWidth = Math.max(
    0,
    homeLayout.contentWidth - mobileShellLayout.contentHorizontalPadding,
  );
  // Owner call 2026-08-06 — two columns is the floor, never one. `minColumns: 1`
  // let every phone from 320 to 389pt (iPhone SE, 13 mini, most Android) collapse
  // to a single full-bleed card while 390pt and up showed two, putting the jump in
  // the middle of the common phone range. The card scales down instead; the 0.85
  // floor in brandCardMetrics keeps the narrowest ones legible, and the title and
  // caption already ellipsize.
  const fitted = fitBrandCardColumns({
    contentWidth: gridFrameWidth,
    gap: homeLayout.topBrandGap,
    maxColumns: 2,
    minColumns: 2,
    size: "L",
  });
  const cardWidth = fitted.cardWidth;

  return {
    cardHeight:
      cardWidth === homeLayout.topBrandCardWidth
        ? homeLayout.topBrandCardHeight
        : getBrandCardLargeHeight(cardWidth, PHONE_CARD_SCALE),
    cardWidth,
    columns: fitted.columns,
    frameWidth: gridFrameWidth,
  };
}

/** Fit-all grid: two columns filling the section frame exactly. */
export function getPromoGridCardWidth(frameWidth: number, gap: number): number {
  return Math.floor((frameWidth - gap) / 2);
}

/**
 * #499 — row count is a SECTION property, not a viewport one. topBrandRowsPerPage is a
 * global metric that TopBrandSection also reads, so specialising it there would resize Top
 * Brands too. Travel and Makeup are one-row rails; everything else keeps the shared rhythm.
 */
export function getPromoSectionRowsPerPage(
  sectionId: string,
  homeLayout: HomeLayoutMetrics,
): number {
  return ONE_ROW_PROMO_SECTION_IDS.has(sectionId)
    ? 1
    : homeLayout.topBrandRowsPerPage;
}

/**
 * Height for a section's rail. A one-row section is exactly one card tall with no gap
 * term — reserving the second row plus its gap is the empty space #499 reports.
 */
export function getPromoSectionGridHeight(
  sectionId: string,
  homeLayout: HomeLayoutMetrics,
): number {
  const rows = getPromoSectionRowsPerPage(sectionId, homeLayout);
  return rows * homeLayout.topBrandCardHeight + (rows - 1) * homeLayout.topBrandGap;
}

export function getPromoSectionPageSize(
  sectionId: string,
  homeLayout: HomeLayoutMetrics,
) {
  // Issue #253: promo rails match Top Brands page size (topBrandCardsPerPage).
  // #499: a one-row section pages by a single row of columns instead.
  return (
    homeLayout.topBrandColumns * getPromoSectionRowsPerPage(sectionId, homeLayout)
  );
}

/**
 * UI-only experiment arm for `discover-brand-rail-density-v1`.
 * `test` shows one extra row of Top Brands / Trending above the fold (2 → 3).
 * Travel and Makeup stay one-row via getPromoSectionRowsPerPage.
 */
export type BrandRailDensityVariant = "control" | "test";

export function withBrandRailDensity(
  homeLayout: HomeLayoutMetrics,
  variant: BrandRailDensityVariant,
): HomeLayoutMetrics {
  if (variant !== "test") {
    return homeLayout;
  }

  const topBrandRowsPerPage = homeLayout.topBrandRowsPerPage + 1;
  const topBrandGridHeight =
    topBrandRowsPerPage * homeLayout.topBrandCardHeight +
    (topBrandRowsPerPage - 1) * homeLayout.topBrandGap;

  return {
    ...homeLayout,
    topBrandCardsPerPage:
      homeLayout.topBrandColumns * topBrandRowsPerPage,
    topBrandGridHeight,
    topBrandRowsPerPage,
  };
}

export function getPagedScrollIndex(
  event: NativeSyntheticEvent<NativeScrollEvent>,
  pageWidth: number,
  maxPageIndex: number
) {
  return getCarouselActiveIndex({
    contentOffsetX: event.nativeEvent.contentOffset.x,
    pageCount: maxPageIndex + 1,
    pageWidth,
  });
}

export {
  buildLoopedHeroBannerSlides,
  getLoopedHeroBannerActiveIndex,
  getLoopedHeroBannerAutoAdvanceTarget,
  getLoopedHeroBannerDotScrollX,
  nextBannerIndex,
  normalizeBannerIndex,
  prevBannerIndex,
  resolveLoopedHeroBannerJumpTarget,
} from "./homeHeroBannerCarousel";
