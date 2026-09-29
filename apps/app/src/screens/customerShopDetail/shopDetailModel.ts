import sideWatchImage from "../../../assets/home-side-watch.png";
import questBannerImage from "../../../assets/quest-banner-en.png";
import {
  type ShopCompetitorRateLabel,
  type TrackingPeriodStep,
} from "@mobile/api/merchantMapper";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";

export const shopBannerAssets = {
  "home-side-watch": sideWatchImage,
} as const;

export const questBannerAssets = {
  "quest-banner-en": questBannerImage,
} as const;

// Identity fields widen to string so the live-mapped merchant (real ids and
// rates from the backend) satisfies the same view-model as the fixture.
// trackingPeriod widens off the fixture's literal tuple so API-derived
// per-brand windows (mapper's buildTrackingPeriodSteps) fit the same shape.
export type ShopDetail = Omit<
  typeof webShopDetailGroceryGalaxy,
  "bannerAsset" | "brand" | "cashback" | "category" | "id" | "trackingPeriod"
> & {
  /** Design-parity fixture art only; a live shop never carries it (#2840). */
  bannerAsset?: keyof typeof shopBannerAssets;
  /** #465 — single-rate offer ("All product types"); hides the per-type breakdown.
   *  Undefined for the design-parity fixture (a multi-type brand), which keeps it. */
  allProductTypes?: boolean;
  bannerUri?: string;
  brand: string;
  cashback: string;
  category: string;
  customTerms?: string;
  id: string;
  /** #503 — platform/marketplace brand; drives the suggestion rails below. */
  isPlatform?: boolean;
  logoUri?: string;
  /** #955 — structured Max cap from live offer; null/absent when unset. */
  maxCap?: number | null;
  maxCapCurrency?: string;
  merchantId?: number;
  noteToUser?: string;
  offerId?: number;
  policyCategoryId?: string;
  source?: "involve" | "optimise" | "manual" | "accesstrade" | "impact";
  /** Live offers set this from `extra_cashback_tag`; only `true` shows the badge (#472). */
  showExtraCashbackTag?: boolean;
  /** Admin "Expire in {n} days" tag; null/absent when off. */
  expireInDays?: number | null;
  trackingPeriod: readonly TrackingPeriodStep[];
  trackingUrl?: string;
  competitorRateLabels?: ShopCompetitorRateLabel[];
  /** Upsize highlight — upsized lines (new rate only) boxed above the normal list while live. */
  upsizeRates?: readonly {
    name: string;
    previousRate?: string | null;
    rate: string;
  }[];
  /** Admin end date (YYYY-MM-DD) behind "Now to {date}"; null/absent when open-ended. */
  upsizeEndsOn?: string | null;
};
