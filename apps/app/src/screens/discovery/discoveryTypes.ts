import { type ViewStyle } from "react-native";

import { webCategoryDirectory } from "@mobile/design/webDesignParity";
import { type MobileRouteId } from "@mobile/navigation/routes";

export type DiscoveryVariant = Extract<
  MobileRouteId,
  "brand" | "category" | "coupons" | "discover" | "shops"
>;

type FixtureCategoryDirectoryItem = (typeof webCategoryDirectory.cards)[number];
/** Widened so live category cards from the API share the same shape as fixtures. */
export type CategoryDirectoryItem = Omit<
  FixtureCategoryDirectoryItem,
  "href" | "imageAsset" | "title"
> & {
  href: string;
  imageAsset: string;
  title: string;
};

/** Runtime directory row — fixtures and live API offers both satisfy this shape. */
export type BrandDirectoryStore = {
  addedAt: string;
  brand: string;
  cashback: string;
  category: string;
  href: string;
  id: string;
  label: string;
  logoUri: string;
  popularity: number;
  position: number;
  showGrabCoupon: boolean;
  // #724-adjacent — "Expire in {n} days" tag; absent/null on stores without it.
  expireInDays?: number | null;
  // #3885 — Brand info tags; absent/false when off or the list omits the field.
  isPlatform?: boolean;
  isTopBrand?: boolean;
  shopType: string;
  tint: string;
  // #586 — true for an Involve Commission Xtra shop; drives the "Xtra" boosted-
  // cashback badge. Absent/false on ordinary offer-backed stores.
  isXtra?: boolean;
  // The marketplace an Xtra shop sells on ("Shopee"), shown above its name.
  platform?: string;
  // An Xtra shop's own number (Involve shopId); its heart saves the shop by it (รายการโปรด).
  xtraShopId?: number;
};

export type ShopDirectoryStore = BrandDirectoryStore;
export type DirectoryPromo = {
  aspectRatio: number;
  title: string;
  slides: readonly {
    accessibilityLabel: string;
    href?: string;
    id: string;
    imageAsset?: string;
    imageUri?: string;
    slot?: number;
  }[];
};
export type WebViewStyle = ViewStyle & {
  transitionDuration?: string;
  transitionProperty?: string;
  transitionTimingFunction?: string;
  willChange?: string;
};
