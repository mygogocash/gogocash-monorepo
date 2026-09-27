/**
 * Brand-card geometry for the shared `BrandCard` (sizes L + S).
 *
 * Lives beside BrandCard because it mirrors that component's box model —
 * if padding / title / cashback / heart / coupon chrome change in BrandCard.tsx,
 * the scaled metrics here must change with them.
 *
 * Canonical sizes (scale = 1):
 *   L  176 wide — Top Brands / directory large cards
 *   S  144 wide — compact rails / related / favorites
 *
 * Narrower available width ⇒ proportionally smaller height, logo, heart, tag,
 * title, cashback type, and padding (#1052). Scale clamps to [0.85, 1] so we
 * never invent a third illegible design under the min-width floors.
 *
 * #1091 — the logo stage is 1:1 with the card's inner content width for BOTH
 * sizes, derived here rather than passed in per surface. The S card used to take
 * a caller-supplied height off a fixed 117pt canonical, so "Popular brands"
 * (search) rendered a 117pt logo where "Top Brands" (home) rendered 158pt at the
 * same card width. Card geometry is a function of card width, nothing else.
 */
import { spacing } from "@mobile/theme/tokens";

/**
 * Narrowest each brand card may render before its cashback row clips. Measured
 * with canvas `measureText` in the shipped font (DM Sans) at canonical type:
 *
 *   L: "Cashback up to" @11px (80) + row gap (10) + widest value "2.45%" @18px
 *      bold (54) + chrome (18) = 162   → canonical directory card 158.4
 *   S: "Cashback up to" @10px (73) + row gap (4)  + widest value "2.45%" @16px
 *      bold (48) + chrome (18) = 143   → canonical compact card 144
 *
 * Those sums use CANONICAL type, so they are conservative: at the floor the card
 * is scaled, and the caption scales with it. Checked at the S floor after #1090
 * widened the caption to "Cashback up to" (+1 space, ~0.26em):
 *
 *   140pt card → scale 0.972 → caption 9.7px (71.0) + gap (4) + value 15.6px
 *   (46.7) = 121.6 against 122 of inner row. Fits.
 *
 * So the floors stay at the values below rather than rising with the caption.
 * Raising S to 143 was tried and reverted: `getCategoryGridMetrics` derives its
 * 320px two-column threshold from this constant, so +3 collapsed that breakpoint
 * to ONE full-bleed card per row — a worse outcome than the ~0.4pt of row slack
 * it was protecting.
 *
 * A grid may scale a card between these and its natural size, but must drop a
 * column rather than go under. Ignoring this is what turned the category pages
 * into a third, illegible design ("Cash…", "C…").
 */
export const BRAND_CARD_MIN_WIDTH = { L: 158, S: 140 } as const;

/** Design-time card widths where scale = 1 (L Top Brands / S compact). */
export const BRAND_CARD_CANONICAL_WIDTH = { L: 176, S: 144 } as const;

/** Floor so tiniest phones stay readable; never invent a third clipped design. */
export const BRAND_CARD_SCALE_MIN = 0.85;

/**
 * The width every card GROWS from, for both sizes — deliberately not each size's
 * own canonical.
 *
 * The S card is declared at 144 but no surface renders it there: measured, the
 * phone grids hand it 138–234pt (category page 173 on an iPhone 14, 234 on a
 * foldable). Growing it from 144 therefore overshot — a "compact" card rendered
 * 16.8px type where the "large" card at the same width rendered 14.8px, and its
 * height passed the tablet L card. Growing both sizes from the L canonical keeps
 * the compact card provably at or under the large card at every width, while its
 * smaller canonical TYPE (14/16 vs 16/18) is what still makes it the small card.
 *
 * Shrinking is unchanged and still measured against each size's own canonical, so
 * the narrowest phones keep today's numbers rather than dropping to ~8.5px type.
 */
export const BRAND_CARD_GROWTH_REFERENCE = BRAND_CARD_CANONICAL_WIDTH.L;

export type BrandCardSize = keyof typeof BRAND_CARD_MIN_WIDTH;

/**
 * Owner call 2026-08-06 — `growPastCanonical` lifts the scale's upper clamp so a
 * card WIDER than canonical scales its type, heart and padding up by the same
 * ratio, instead of freezing them while `logoSquare` (derived from card width)
 * keeps growing. A 224pt card used to render a 202pt logo under 16px type.
 *
 * Phones only. Tablet and desktop leave it off and keep today's exact numbers,
 * which is why it defaults to `false` rather than flipping the shared default.
 *
 * The 0.85 FLOOR is deliberately unaffected in both modes — it is what stops the
 * narrowest phones inventing a third, clipped design.
 *
 * Whatever a surface passes here it must ALSO pass to `getBrandCardLargeHeight`,
 * or the virtualized row it reserves will be shorter than the card it renders.
 */
export type BrandCardScaleOptions = {
  readonly growPastCanonical?: boolean;
  /**
   * The OS text multiplier the surface renders at (`useWindowDimensions()
   * .fontScale`). The L card's name and cashback line boxes grow with it, up to
   * BRAND_CARD_MAX_FONT_SCALE, and so does the height reserved for them. Only
   * the reserved height reads it; the card caps its own text at the same value.
   * Omitted means 1: today's exact card.
   */
  readonly fontScale?: number;
};

/**
 * OS text-size cap for the L card's name, caption and cashback rate (200%
 * device pass, 2026-09-27). The rate still grows by half, and the card grows
 * with it when the surface passes `fontScale`; uncapped, 2x type cannot sit
 * beside the caption in a two-up card at all.
 */
export const BRAND_CARD_MAX_FONT_SCALE = 1.5;

/** The multiplier the L card's text renders at: the OS scale within [1, cap]. */
function brandCardTextScale(fontScale: number | undefined): number {
  if (typeof fontScale !== "number" || !Number.isFinite(fontScale)) {
    return 1;
  }
  return Math.min(BRAND_CARD_MAX_FONT_SCALE, Math.max(1, fontScale));
}

/**
 * The single opt-in every PHONE surface passes — to the metrics AND to the row
 * height helper. Shared as one frozen object so a surface cannot opt the card in
 * and forget the row it sits in. Tablet and desktop pass nothing.
 */
export const PHONE_CARD_SCALE: BrandCardScaleOptions = Object.freeze({
  growPastCanonical: true,
});

/**
 * Pick the densest column count whose resulting card still clears its size's
 * floor. `maxColumns` stays the design's preferred density for the viewport;
 * this only ever reduces it.
 *
 * Two columns is the floor — one full-bleed card per row reads as a broken grid.
 */
export function fitBrandCardColumns({
  contentWidth,
  gap,
  maxColumns,
  minColumns = 2,
  size,
}: {
  contentWidth: number;
  gap: number;
  maxColumns: number;
  minColumns?: number;
  size: BrandCardSize;
}): { cardWidth: number; columns: number } {
  const widthAt = (count: number) =>
    (contentWidth - gap * Math.max(0, count - 1)) / count;

  let columns = Math.max(minColumns, maxColumns);
  while (columns > minColumns && widthAt(columns) < BRAND_CARD_MIN_WIDTH[size]) {
    columns -= 1;
  }

  return { cardWidth: widthAt(columns), columns };
}

function roundPx(value: number): number {
  return Math.round(value);
}

function roundFont(value: number): number {
  return Number(value.toFixed(1));
}

export function getBrandCardScale(
  size: BrandCardSize,
  cardWidth: number,
  options?: BrandCardScaleOptions,
): number {
  if (!Number.isFinite(cardWidth) || cardWidth <= 0) {
    return BRAND_CARD_SCALE_MIN;
  }
  // Shrinking is measured against this size's own canonical, and is capped at 1.
  const shrink = Math.min(
    1,
    Math.max(BRAND_CARD_SCALE_MIN, cardWidth / BRAND_CARD_CANONICAL_WIDTH[size]),
  );
  if (!options?.growPastCanonical) {
    return shrink;
  }
  // Growth is measured against the shared reference, so S can never overtake L.
  return Math.max(shrink, cardWidth / BRAND_CARD_GROWTH_REFERENCE);
}

/**
 * #1091 — the logo stage is the card's inner content box, square. Both sizes
 * derive it the same way, so two surfaces rendering the same card width render
 * the same logo. RN's box model puts `borderWidth` inside `width`, so the
 * border counts as chrome alongside padding.
 */
function innerContentWidth(cardWidth: number, chrome: number): number {
  if (!Number.isFinite(cardWidth)) {
    return 0;
  }
  return Math.max(0, cardWidth - chrome);
}

/** Favorite visual may shrink; keep a ≥44pt touch target via hitSlop. */
function heartHitSlopFor(heartSize: number): number {
  return Math.max(8, Math.ceil((44 - heartSize) / 2));
}

export type ScaledLargeBrandCardMetrics = {
  scale: number;
  padding: number;
  border: number;
  /** Side (pt) of the 1:1 logo stage — the card's inner content width (#1091). */
  logoSquare: number;
  heartSize: number;
  heartIconSize: number;
  heartInset: number;
  heartHitSlop: number;
  couponChipHeight: number;
  couponFontSize: number;
  couponIconSize: number;
  couponInset: number;
  couponGap: number;
  couponPaddingHorizontal: number;
  titleFontSize: number;
  titleLineHeight: number;
  metaSpacing: number;
  cashbackCaptionFontSize: number;
  cashbackValueFontSize: number;
  cashbackValueLineHeight: number;
  cashbackRowGap: number;
  cashbackRowHeight: number;
  cardHeight: number;
};

/** Canonical L chrome at scale 1 — keep in lockstep with BrandCard styles. */
const L_CANONICAL = {
  padding: 8,
  border: 1,
  heartSize: 28,
  heartIconSize: 21,
  heartInset: 8,
  couponChipHeight: 20,
  couponFontSize: 10,
  couponIconSize: 12,
  couponInset: 6,
  couponGap: 4,
  couponPaddingHorizontal: 6,
  titleFontSize: 16,
  titleLineHeight: 20,
  metaSpacing: spacing.xs,
  cashbackCaptionFontSize: 11,
  cashbackValueFontSize: 18,
  cashbackValueLineHeight: 18,
  cashbackRowGap: spacing.sm,
  cashbackRowHeight: 20,
} as const;

export function getScaledLargeBrandCardMetrics(
  cardWidth: number,
  options?: BrandCardScaleOptions,
): ScaledLargeBrandCardMetrics {
  const scale = getBrandCardScale("L", cardWidth, options);
  const padding = roundPx(L_CANONICAL.padding * scale);
  const border = L_CANONICAL.border;
  const heartSize = roundPx(L_CANONICAL.heartSize * scale);
  const titleLineHeight = roundPx(L_CANONICAL.titleLineHeight * scale);
  const cashbackValueLineHeight = roundPx(
    L_CANONICAL.cashbackValueLineHeight * scale,
  );
  const cashbackRowHeight = Math.max(
    roundPx(L_CANONICAL.cashbackRowHeight * scale),
    cashbackValueLineHeight + 2,
  );
  const metaSpacing = roundPx(L_CANONICAL.metaSpacing * scale);
  const chrome = (padding + border) * 2;
  const logoSquare = innerContentWidth(cardWidth, chrome);
  // Large OS text: the platform multiplies both line boxes by the text scale,
  // so the card reserves the difference. Rounded up so a fraction can never
  // clip the rate; toFixed first so float noise cannot add a whole point.
  const textGrowth = Math.ceil(
    Number(
      (
        (titleLineHeight + cashbackRowHeight) *
        (brandCardTextScale(options?.fontScale) - 1)
      ).toFixed(2),
    ),
  );

  return {
    scale,
    padding,
    border,
    logoSquare,
    heartSize,
    heartIconSize: roundPx(L_CANONICAL.heartIconSize * scale),
    heartInset: roundPx(L_CANONICAL.heartInset * scale),
    heartHitSlop: heartHitSlopFor(heartSize),
    couponChipHeight: roundPx(L_CANONICAL.couponChipHeight * scale),
    couponFontSize: roundFont(L_CANONICAL.couponFontSize * scale),
    couponIconSize: roundFont(L_CANONICAL.couponIconSize * scale),
    couponInset: roundPx(L_CANONICAL.couponInset * scale),
    couponGap: roundPx(L_CANONICAL.couponGap * scale),
    couponPaddingHorizontal: roundPx(L_CANONICAL.couponPaddingHorizontal * scale),
    titleFontSize: roundFont(L_CANONICAL.titleFontSize * scale),
    titleLineHeight,
    metaSpacing,
    cashbackCaptionFontSize: roundFont(L_CANONICAL.cashbackCaptionFontSize * scale),
    cashbackValueFontSize: roundFont(L_CANONICAL.cashbackValueFontSize * scale),
    cashbackValueLineHeight,
    cashbackRowGap: roundPx(L_CANONICAL.cashbackRowGap * scale),
    cashbackRowHeight,
    cardHeight:
      chrome +
      logoSquare +
      metaSpacing +
      titleLineHeight +
      metaSpacing +
      cashbackRowHeight +
      textGrowth,
  };
}

export function getBrandCardLargeHeight(
  cardWidth: number,
  options?: BrandCardScaleOptions,
): number {
  return getScaledLargeBrandCardMetrics(cardWidth, options).cardHeight;
}

export type ScaledCompactBrandCardMetrics = {
  scale: number;
  padding: number;
  border: number;
  /** Side (pt) of the 1:1 logo stage — the card's inner content width (#1091). */
  logoSquare: number;
  titleFontSize: number;
  titleLineHeight: number;
  cashbackCaptionFontSize: number;
  cashbackValueFontSize: number;
  cashbackValueLineHeight: number;
  metaGap: number;
  heartSize: number;
  heartIconSize: number;
  heartInset: number;
  heartHitSlop: number;
  couponChipHeight: number;
  couponFontSize: number;
  couponIconSize: number;
  couponInset: number;
  couponGap: number;
  couponPaddingHorizontal: number;
  cardHeight: number;
};

const S_CANONICAL = {
  padding: 8,
  border: 1,
  titleFontSize: 14,
  titleLineHeight: 17.5,
  cashbackCaptionFontSize: 10,
  cashbackValueFontSize: 16,
  cashbackValueLineHeight: 16,
  metaGap: 4,
  heartSize: 28,
  heartIconSize: 18,
  heartInset: 8,
  couponChipHeight: 20,
  couponFontSize: 10,
  couponIconSize: 12,
  couponInset: 6,
  couponGap: 4,
  couponPaddingHorizontal: 6,
} as const;

export function getScaledCompactBrandCardMetrics(
  cardWidth: number,
  options?: BrandCardScaleOptions,
): ScaledCompactBrandCardMetrics {
  const scale = getBrandCardScale("S", cardWidth, options);
  const padding = roundPx(S_CANONICAL.padding * scale);
  const border = S_CANONICAL.border;
  const titleLineHeight = roundFont(S_CANONICAL.titleLineHeight * scale);
  const cashbackValueLineHeight = roundPx(
    S_CANONICAL.cashbackValueLineHeight * scale,
  );
  const metaGap = roundPx(S_CANONICAL.metaGap * scale);
  const heartSize = roundPx(S_CANONICAL.heartSize * scale);
  const chrome = (padding + border) * 2;
  const logoSquare = innerContentWidth(cardWidth, chrome);
  // Exact box accounting: chrome + logo + the TWO container gaps (logo→title,
  // title→cashback) + both text line boxes. The old formula counted one gap and
  // no border, and carried a 5.5pt slack constant to cover the shortfall.
  const cardHeight = Number(
    (
      chrome +
      logoSquare +
      metaGap +
      titleLineHeight +
      metaGap +
      cashbackValueLineHeight
    ).toFixed(2),
  );

  return {
    scale,
    padding,
    border,
    logoSquare,
    titleFontSize: roundFont(S_CANONICAL.titleFontSize * scale),
    titleLineHeight,
    cashbackCaptionFontSize: roundFont(S_CANONICAL.cashbackCaptionFontSize * scale),
    cashbackValueFontSize: roundFont(S_CANONICAL.cashbackValueFontSize * scale),
    cashbackValueLineHeight,
    metaGap,
    heartSize,
    heartIconSize: roundPx(S_CANONICAL.heartIconSize * scale),
    heartInset: roundPx(S_CANONICAL.heartInset * scale),
    heartHitSlop: heartHitSlopFor(heartSize),
    couponChipHeight: roundPx(S_CANONICAL.couponChipHeight * scale),
    couponFontSize: roundFont(S_CANONICAL.couponFontSize * scale),
    couponIconSize: roundFont(S_CANONICAL.couponIconSize * scale),
    couponInset: roundPx(S_CANONICAL.couponInset * scale),
    couponGap: roundPx(S_CANONICAL.couponGap * scale),
    couponPaddingHorizontal: roundPx(S_CANONICAL.couponPaddingHorizontal * scale),
    cardHeight,
  };
}
