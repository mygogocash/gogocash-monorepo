import { buildReferralCardCopy, type ReferralCardCopy } from "@mobile/api/referralBonusCopy";
import {
  filterShopCashbackTipsForCategory,
  type ShopCashbackTip,
  type ShopCashbackTipId,
} from "@mobile/components/shop/shopCashbackTipsTypes";
import type { ShopListStore } from "@mobile/components/v2/shops/shopListV2Model";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import type { StatusToneId } from "@mobile/theme/v2Tokens";

/*
 * Pure decisions for the lower v2 shop-detail sections (tips, related
 * brands). The controller still owns the data (the same fixture tips and the
 * same brandCatalog / brandPlatformShops / brandPlatformDeals feeds); these
 * helpers only decide how the v2 kit presents them.
 */

/**
 * Icon-plate tone per tip, by what the tip means — never another service's
 * hue (a hue belongs to one service). A warning that loses cashback is
 * danger, a check the member must make is pending, and practical advice is
 * info. The tip's own title and body still carry the meaning.
 */
export const SHOP_V2_TIP_TONES: Readonly<Record<ShopCashbackTipId, StatusToneId>> = {
  "excluded-products": "danger",
  "check-terms": "pending",
  "payment-fail": "pending",
  "restart-platform": "info",
  "no-adblock": "info",
  "empty-cart": "info",
  "accept-cookies": "info",
};

/** The tips a shop shows: the legacy category filter, unchanged. */
export function resolveShopV2Tips(
  tips: readonly ShopCashbackTip[],
  shopCategory: string,
): ShopCashbackTip[] {
  return filterShopCashbackTipsForCategory(tips, shopCategory);
}

/**
 * The v2 referral card's headline while no live bonus percent is known — on
 * first paint, and for good if the public read fails. It names the reward
 * without a figure (existing catalog copy, translated), so the card never
 * shows the fixture's "10%" as if it were the live rate.
 */
export const SHOP_V2_REFERRAL_NUMBER_FREE_COPY = {
  title: "Referral bonus",
  subtitle: "Earn cash whenever a friend you invited shops.",
  body: "Share your link and invite your friends.",
} as const;

const NO_REFERRAL_COPY: ReferralCardCopy = { actionLabel: "", body: "", subtitle: "", title: "" };

/**
 * Whether `percent` is a live, payable referral bonus. Delegates to
 * buildReferralCardCopy — the one rule for which percents may be shown — by
 * checking whether it replaced the fallback.
 */
export function hasShopV2LiveReferralPercent(percent: number | undefined): boolean {
  return buildReferralCardCopy(percent, NO_REFERRAL_COPY) !== NO_REFERRAL_COPY;
}

/**
 * The copy the v2 card shows: the controller's live copy when the percent is
 * live, else the number-free headline with the same action label.
 */
export function resolveShopV2ReferralCopy(
  referralCopy: ReferralCardCopy,
  bonusPercent: number | undefined,
): ReferralCardCopy {
  return hasShopV2LiveReferralPercent(bonusPercent)
    ? referralCopy
    : { ...SHOP_V2_REFERRAL_NUMBER_FREE_COPY, actionLabel: referralCopy.actionLabel };
}

/** Two-up feature cards for a single brand's "Explore more brands". */
export const SHOP_V2_RELATED_GRID_MAX = 4;
/** Platform rails keep the legacy six per rail. */
export const SHOP_V2_RELATED_RAIL_MAX = 6;

export type ShopV2RelatedKind = "brands" | "shops" | "deals";

export type ShopV2RelatedSection = {
  readonly id: ShopV2RelatedKind;
  readonly layout: "grid" | "rail";
  readonly stores: readonly ShopListStore[];
};

/**
 * One related-store card for the v2 kit, from the same directory row the
 * legacy rail renders.
 *
 * - href: a single brand links to `/shop/{id}` (the legacy rail's rule); the
 *   platform's own shops and deals keep the href their mapper built (Xtra
 *   `?xtra=1&xtraShopId=` routes, or the deal's parent shop).
 * - cashback: a deal row carries its voucher CODE in `cashback`, not a rate.
 *   The kit prints any figure as "Up to {rate}", so a code would read as a
 *   cashback claim; deal cards therefore show no rate line at all.
 */
export function toShopV2RelatedStore(
  store: BrandDirectoryStore,
  kind: ShopV2RelatedKind,
): ShopListStore {
  return {
    id: store.id,
    brand: store.brand,
    cashback: kind === "deals" ? "" : store.cashback,
    category: store.category,
    href: kind === "brands" ? `/shop/${store.id}` : store.href,
    logoUri: store.logoUri,
    tint: store.tint,
    showGrabCoupon: store.showGrabCoupon === true,
    expireInDays: store.expireInDays ?? null,
    isXtra: store.isXtra === true,
  };
}

/**
 * The related sections for one shop, in the legacy order (#503): a platform
 * brand shows its own shops then its own deals as rails; a single brand shows
 * similar brands as a two-up grid capped at four. Empty sections are dropped,
 * so an empty or failed feed hides its section exactly as the legacy rail did.
 */
export function buildShopV2RelatedSections({
  isPlatform,
  platformDeals,
  platformShops,
  relatedBrands,
}: {
  readonly isPlatform: boolean;
  readonly platformDeals: readonly BrandDirectoryStore[];
  readonly platformShops: readonly BrandDirectoryStore[];
  readonly relatedBrands: readonly BrandDirectoryStore[];
}): ShopV2RelatedSection[] {
  const sections: ShopV2RelatedSection[] = isPlatform
    ? [
        {
          id: "shops",
          layout: "rail",
          stores: platformShops
            .slice(0, SHOP_V2_RELATED_RAIL_MAX)
            .map((store) => toShopV2RelatedStore(store, "shops")),
        },
        {
          id: "deals",
          layout: "rail",
          stores: platformDeals
            .slice(0, SHOP_V2_RELATED_RAIL_MAX)
            .map((store) => toShopV2RelatedStore(store, "deals")),
        },
      ]
    : [
        {
          id: "brands",
          layout: "grid",
          stores: relatedBrands
            .slice(0, SHOP_V2_RELATED_GRID_MAX)
            .map((store) => toShopV2RelatedStore(store, "brands")),
        },
      ];
  return sections.filter((section) => section.stores.length > 0);
}
