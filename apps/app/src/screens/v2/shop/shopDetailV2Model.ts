import type { TrackingPeriodStep } from "@mobile/api/merchantMapper";
import { cutMoney2 } from "@gogocash/contracts";
import type { ShopCoupon } from "@mobile/api/shopCouponTypes";
import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import type { ShopTermsViewModel } from "@mobile/account/policyResource";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";

/*
 * Pure decisions for the v2 (Gojek-pattern) shop detail body. The controller
 * (CustomerShopDetailScreen) owns data, activation and analytics; these
 * helpers only decide what the presentation shows, so each rule is testable
 * without mounting a screen.
 *
 * Spec: .superpowers/sdd/2026-09-26-gogocash-2.0-frontend/gojek-research/
 * shop-merchant-research.json (sections 1-16).
 */

/** The fields the v2 body reads. The controller's ShopDetail satisfies it. */
export type ShopDetailV2Shop = {
  readonly id: string;
  readonly brand: string;
  readonly cashback: string;
  readonly category: string;
  readonly bannerUri?: string;
  readonly logoUri?: string;
  readonly logoText: string;
  readonly maxCap?: number | null;
  readonly maxCapCurrency?: string;
  readonly maxPerTransaction: string;
  readonly showExtraCashbackTag?: boolean;
  readonly extraCashback: string;
  /** #3885 — Platform brand tag from admin Brand info. */
  readonly isPlatform?: boolean;
  /** #3885 — Top brand tag from admin Top Brands flag. */
  readonly isTopBrand?: boolean;
  readonly expireInDays?: number | null;
  readonly upsizeRates?: readonly {
    readonly name: string;
    readonly previousRate?: string | null;
    readonly rate: string;
  }[];
  readonly upsizeEndsOn?: string | null;
  readonly trackingPeriod: readonly TrackingPeriodStep[];
  readonly productRates: readonly { readonly name: string; readonly rate: string }[];
  readonly rateSummary: { readonly from: string; readonly upTo: string };
  readonly allProductTypes?: boolean;
  readonly disclaimer: string;
  readonly note: string;
  readonly shopNowLabel: string;
  readonly deals: {
    readonly title: string;
    readonly emptyTitle: string;
    readonly emptySubtitle: string;
  };
};

/** Hero body below the status bar (dp). The safe-area top is added on top. */
export const SHOP_V2_HERO_BODY = 176;
/**
 * How far the identity sheet rises over the hero: exactly its top radius, so
 * the rounded corners always read against the band or photo (GoFood sheet).
 */
export const SHOP_V2_CARD_OVERLAP = 24;
/** Collapsed title bar height below the status bar. */
export const SHOP_V2_HEADER_BAR = 56;
/**
 * The v2 dock's bar: `bottomNavBarItem` minHeight 72 plus its hairline top
 * border (CustomerMobileBottomNav.tsx), with the safe-area bottom added on top.
 * The sticky Shop Now bar sits exactly this far up so it never covers the dock.
 */
export const SHOP_V2_DOCK_BAR_HEIGHT = 73;
/** Sheet gutters (16, matching the sections column) and its top padding. */
export const SHOP_V2_CARD_PADDING = 16;
export const SHOP_V2_SHEET_PADDING_TOP = 20;
/** Bannerless hero: the white logo tile centred on the band. */
export const SHOP_V2_HERO_LOGO_TILE = 96;
/** Collapsed title bar: the small logo tile beside the brand name. */
export const SHOP_V2_HEADER_LOGO = 28;
/** The floating Shop Now bar (GoFood cart bar): its minimum height. */
export const SHOP_V2_ACTIVATION_PILL_HEIGHT = 64;
/** The solid Shop Now button inside the bar. */
export const SHOP_V2_ACTIVATION_BUTTON_HEIGHT = 48;
/** The floating bar's corner radius (owner, 2026-09-27). */
export const SHOP_V2_ACTIVATION_BAR_RADIUS = 20;
/** First paint estimate of the floating bar (bar + 16 inset); replaced by its measured height. */
export const SHOP_V2_ACTIVATION_BAR_ESTIMATE = 80;
/** Tablet reading column for the content and the sticky bar row. */
export const SHOP_V2_CONTENT_MAX_WIDTH = 640;

/** #564 — the per-type list collapses after five rows. */
export const SHOP_V2_PRODUCT_RATE_LIMIT = 5;

/*
 * FE-042 progressive disclosure: short terms show in full; longer ones show
 * their first conditions and expand in place (no navigation), so the deciding
 * exclusions are readable before the member hands off to the merchant.
 */
export const SHOP_V2_TERMS_FULL_MAX_BULLETS = 4;
export const SHOP_V2_TERMS_FULL_MAX_CHARS = 480;
export const SHOP_V2_TERMS_PREVIEW_BULLETS = 3;
export const SHOP_V2_TERMS_PREVIEW_BODY_LINES = 6;

export type ShopV2HeroMode = "photo" | "band";

/**
 * Below this width:height a "banner" is logo-shaped. The mapper falls back to
 * `logo_circle` when an offer has no banner (resolveShopPageBannerUri), and a
 * square logo cover-cropped across the hero reads as a giant cut-off monogram.
 * Real banners are wide (legacy hero 1200:410); a 4:3 photo still counts.
 */
export const SHOP_V2_BANNER_MIN_ASPECT = 1.25;

/**
 * True when a loaded hero image is logo-shaped rather than a banner. Unknown
 * or zero dimensions (e.g. an SVG with no intrinsic size) are not a verdict.
 */
export function isShopV2LogoShapedBanner(width: unknown, height: unknown): boolean {
  if (typeof width !== "number" || typeof height !== "number") return false;
  if (!(width > 0) || !(height > 0)) return false;
  return width / height < SHOP_V2_BANNER_MIN_ASPECT;
}

/**
 * #427 — a banner photo represents the brand; otherwise the band carries the
 * logo tile. A banner that failed, or loaded logo-shaped, is not a banner.
 */
export function resolveShopV2HeroMode(
  bannerUri: string | undefined,
  bannerFailed: boolean,
  bannerLogoShaped = false,
): ShopV2HeroMode {
  return bannerUri && !bannerFailed && !bannerLogoShaped ? "photo" : "band";
}

/**
 * Max cap label with the mapper's currency, never a hardcoded one. Absent cap
 * means no label at all (#955); an absent currency drops the suffix. The
 * figure is digit-grouped for the member's locale ("150,000 VND" in English,
 * "150.000 VND" in Vietnamese), so a large cap stays readable at a glance.
 */
export function formatShopV2MaxCap(
  maxCap: number | null | undefined,
  currency: string | undefined,
  locale = "en",
): string | null {
  if (maxCap == null) return null;
  const unit = currency?.trim();
  const figure = formatShopV2Figure(maxCap, locale);
  return unit ? `${figure} ${unit}` : figure;
}

function formatShopV2Figure(value: number, locale: string): string {
  try {
    // #3106: cut to 2 decimals, never rounded.
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(cutMoney2(value));
  } catch {
    // An unrecognised locale tag must never hide the cap.
    return String(value);
  }
}

export type ShopV2TermsDisclosure = {
  /** More content exists than the preview shows. */
  readonly collapsible: boolean;
  /** Bullets visible while collapsed (all of them when not collapsible). */
  readonly previewBullets: readonly string[];
  readonly hiddenBulletCount: number;
  /** Line cap for a freeform body while collapsed; undefined = no cap. */
  readonly previewBodyLines: number | undefined;
};

export function resolveShopV2TermsDisclosure(
  terms: Pick<ShopTermsViewModel, "bullets" | "body">,
): ShopV2TermsDisclosure {
  if (terms.body) {
    const collapsible = terms.body.length > SHOP_V2_TERMS_FULL_MAX_CHARS;
    return {
      collapsible,
      previewBullets: [],
      hiddenBulletCount: 0,
      previewBodyLines: collapsible ? SHOP_V2_TERMS_PREVIEW_BODY_LINES : undefined,
    };
  }
  const chars = terms.bullets.reduce((total, bullet) => total + bullet.length, 0);
  const collapsible =
    terms.bullets.length > SHOP_V2_TERMS_FULL_MAX_BULLETS ||
    chars > SHOP_V2_TERMS_FULL_MAX_CHARS;
  const previewBullets = collapsible
    ? terms.bullets.slice(0, SHOP_V2_TERMS_PREVIEW_BULLETS)
    : terms.bullets;
  return {
    collapsible: collapsible && previewBullets.length < terms.bullets.length,
    previewBullets,
    hiddenBulletCount: terms.bullets.length - previewBullets.length,
    previewBodyLines: undefined,
  };
}

export function resolveShopV2ProductRates<T>(
  rates: readonly T[],
  expanded: boolean,
): { readonly visible: readonly T[]; readonly hiddenCount: number; readonly collapsible: boolean } {
  const collapsible = rates.length > SHOP_V2_PRODUCT_RATE_LIMIT;
  return {
    collapsible,
    visible: collapsible && !expanded ? rates.slice(0, SHOP_V2_PRODUCT_RATE_LIMIT) : rates,
    hiddenCount: Math.max(0, rates.length - SHOP_V2_PRODUCT_RATE_LIMIT),
  };
}

/** GoFood's promos card lists this many real coupon titles under its count. */
export const SHOP_V2_COUPON_SUMMARY_TITLE_LIMIT = 2;

export type ShopV2CouponSummary = {
  /** coupons.length — the real number the coupon list below renders. */
  readonly count: number;
  readonly titles: readonly { readonly id: string; readonly title: string }[];
};

/**
 * CouponsSummaryCard (GoFood "{n} promos are available"). It exists only for
 * coupons that actually loaded: nothing while loading, on error/offline/
 * disabled, or at zero, so the card never claims a count the list below does
 * not show. Titles are the coupons' own names (blank ones skipped), never a
 * computed saving.
 */
export function resolveShopV2CouponSummary(
  coupons: readonly Pick<ShopCoupon, "id" | "name">[],
  status: CustomerAccountResourceStatus,
): ShopV2CouponSummary | null {
  if (status !== "ready" || coupons.length === 0) return null;
  const titles: { readonly id: string; readonly title: string }[] = [];
  for (const coupon of coupons) {
    if (titles.length >= SHOP_V2_COUPON_SUMMARY_TITLE_LIMIT) break;
    const title = coupon.name.trim();
    if (title) titles.push({ id: coupon.id, title });
  }
  return { count: coupons.length, titles };
}

export type ShopV2ChipId =
  | "upsize"
  | "bestRate"
  | "platformBrand"
  | "topBrand"
  | "extraCashback"
  | "expire";

/** Chips only for data that exists — never an invented badge. */
export function resolveShopV2Chips({
  bestRate,
  expireInDays,
  isPlatform,
  isTopBrand,
  showExtraCashbackTag,
  upsizeCount,
}: {
  readonly bestRate: boolean;
  readonly expireInDays: number | null | undefined;
  readonly isPlatform?: boolean;
  readonly isTopBrand?: boolean;
  readonly showExtraCashbackTag: boolean | undefined;
  readonly upsizeCount: number;
}): readonly ShopV2ChipId[] {
  const chips: ShopV2ChipId[] = [];
  if (upsizeCount > 0) chips.push("upsize");
  if (bestRate) chips.push("bestRate");
  // #3885 — Brand info flags; only an explicit admin `true` shows each tag.
  if (isPlatform === true) chips.push("platformBrand");
  if (isTopBrand === true) chips.push("topBrand");
  // #472 — only an explicit admin `true` shows the tag.
  if (showExtraCashbackTag === true) chips.push("extraCashback");
  if (typeof expireInDays === "number" && expireInDays > 0) chips.push("expire");
  return chips;
}

/**
 * "within 30 day" carries a dynamic count the catalog cannot hold per value:
 * translate the halves around the number (same rule as the legacy strip).
 */
export function translateShopV2TrackingDetail(
  detail: string,
  tc: (english: string) => string,
): string {
  const match = detail.match(/^within (\d+) day$/);
  return match ? `${tc("within")} ${match[1]} ${tc("day")}` : tc(detail);
}

/**
 * The mapper hands back the design fixture's 30/30 steps BY REFERENCE when the
 * offer sends no tracking_period (merchantMapper: buildTrackingPeriodSteps ??
 * fixtureShop.trackingPeriod). Those are a default, not this merchant's data,
 * so "Cashback Tracking Period" never presents their day counts as the
 * merchant's own.
 */
export function isShopV2DefaultTrackingPeriod(steps: readonly TrackingPeriodStep[]): boolean {
  return steps === (webShopDetailGroceryGalaxy.trackingPeriod as readonly TrackingPeriodStep[]);
}

/**
 * The same colour at alpha 0, so a fade into a surface token starts from that
 * token's own hue instead of a hand-copied rgba literal (which drifts the day
 * the token is retuned). Accepts the token formats in v2Surfaces: #RGB,
 * #RRGGBB and rgb()/rgba(). toSvgStop turns the result into an opaque
 * stopColor + stopOpacity 0, which Android honours.
 */
export function shopV2TransparentOf(color: string): string {
  const value = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const digits =
      hex[1].length === 3
        ? hex[1]
            .split("")
            .map((digit) => digit + digit)
            .join("")
        : hex[1];
    const [r, g, b] = [0, 2, 4].map((index) => Number.parseInt(digits.slice(index, index + 2), 16));
    return `rgba(${r}, ${g}, ${b}, 0)`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(value);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, 0)`;
  return "transparent";
}

/** The headline rate (the bar pill and the identity badge): the real rate, or nothing (never "0%" or "—"). */
export function resolveShopV2HeadlineRate(cashback: string): string | null {
  return resolveListRate(cashback);
}

export type ShopV2HeaderThresholds = {
  /** Scroll offsets over which the bar's surface fades in. */
  readonly surface: readonly [number, number];
  /** Scroll offsets over which the brand title rises in. */
  readonly title: readonly [number, number];
};

/**
 * The compact bar turns solid just before the sheet reaches it, and the title
 * appears as the sheet's own name slides under the bar. The sheet has the same
 * geometry in photo and band mode (the logo tile lives in the band), so the
 * name's offset does not depend on the hero mode.
 */
export function resolveShopV2HeaderThresholds({
  heroHeight,
  barHeight,
}: {
  readonly heroHeight: number;
  readonly barHeight: number;
}): ShopV2HeaderThresholds {
  const surfaceEnd = Math.max(1, heroHeight - barHeight);
  const nameTop = heroHeight - SHOP_V2_CARD_OVERLAP + SHOP_V2_SHEET_PADDING_TOP;
  const titleStart = Math.max(0, nameTop - barHeight - 8);
  return {
    surface: [Math.max(0, surfaceEnd - 48), surfaceEnd],
    title: [titleStart, titleStart + 28],
  };
}
