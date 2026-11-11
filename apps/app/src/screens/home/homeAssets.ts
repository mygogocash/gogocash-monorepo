import { type ImageSourcePropType, type TextStyle } from "react-native";

import homeBannerImage from "../../../assets/home-banner.png";
import promoBlackFridayImage from "../../../assets/home-promo-black-friday.png";
import promoHolidayImage from "../../../assets/home-promo-holiday.png";
import promoFashionImage from "../../../assets/home-promo-fashion.png";
import sideGroceryImage from "../../../assets/home-side-grocery.png";
import sideWatchImage from "../../../assets/home-side-watch.png";
import lazadaLogo from "../../../assets/partner-lazada.png";
import sheinLogo from "../../../assets/partner-shein.png";
import shopeeLogo from "../../../assets/partner-shopee.png";
import {
  AirplaneTilt,
  BookOpen as BookOpenIcon,
  CircleUserRound as ProfileIcon,
  Cloud,
  DeviceMobile,
  Fire,
  Grid2X2 as GridIcon,
  Heartbeat,
  Home as HomeIcon,
  type IconComponent,
  Link2 as LinkIcon,
  Shirt,
  ShoppingBag as ShoppingBagIcon,
  SquaresFour,
  Store as StoreIcon,
  Storefront,
  Tag,
  Tags as TagsIcon,
  Trophy as TrophyIcon,
  WalletCards as WalletIcon,
} from "@mobile/theme/icons";
import { typography } from "@mobile/theme/tokens";

export type HomeIconComponent = IconComponent;

export const heroBannerAssets: Record<string, ImageSourcePropType> = {
  "home-banner": homeBannerImage,
  "home-side-grocery": sideGroceryImage,
  "home-side-watch": sideWatchImage,
  "home-promo-black-friday": promoBlackFridayImage,
  "home-promo-holiday": promoHolidayImage,
  "home-promo-fashion": promoFashionImage,
};

export const brandLogoAssets: Record<string, ImageSourcePropType> = {
  lazada: lazadaLogo,
  shein: sheinLogo,
  shopee: shopeeLogo,
};

// #497 — the mobile explore bar mirrors the desktop nav, so it must cover every icon the
// desktop items use. ShortcutIcon silently falls back to a shopping bag for unknown names,
// which would render four identical bags rather than an error.
export const shortcutIcons: Record<string, HomeIconComponent> = {
  digital: Cloud,
  education: BookOpenIcon,
  electronics: DeviceMobile,
  fashion: Shirt,
  fire: Fire,
  health: Heartbeat,
  promotion: TagsIcon,
  shop: StoreIcon,
  shops: GridIcon,
  travel: AirplaneTilt,
};

export const desktopNavIcons: Record<string, IconComponent> = {
  electronics: DeviceMobile,
  health: Heartbeat,
  promotion: Tag,
  shop: Storefront,
  shops: SquaresFour,
  travel: AirplaneTilt,
};

export const bottomNavIcons: Record<string, HomeIconComponent> = {
  golink: LinkIcon,
  home: HomeIcon,
  profile: ProfileIcon,
  quest: TrophyIcon,
  wallet: WalletIcon,
};

export const homeIconStrokeWidth = typography.iconStrokeWidth;

export const webSearchInputFocusReset = {
  outlineStyle: "none",
  outlineWidth: 0,
} as unknown as TextStyle;

/*
 * Gradient stops, painted by LinearGradientFill (react-native-svg) so the
 * PHONE renders them too. These were `backgroundImage` strings — web-only, so
 * native silently painted the flat fallback colour instead
 * (native-gradient-parity.test.ts locks the pattern out). Colours and stop
 * positions are byte-carried from the web design:
 * GoLink backdrop: linear-gradient(120deg, #E6F7EF 0%, #EEF4FF 58%, #E1EFFF 100%)
 * Header:          linear-gradient(135deg, #006B52 0%, #009D78 48%, #20C7A1 100%)
 */
export const goLinkBackdropGradientStops = [
  ["0", "#E6F7EF"],
  ["0.58", "#EEF4FF"],
  ["1", "#E1EFFF"],
] as const;

export const mobileTabletHeaderGradientStops = [
  ["0", "#006B52"],
  ["0.48", "#009D78"],
  ["1", "#20C7A1"],
] as const;

/**
 * The header gradient's colours along its top edge, left → right. The header
 * paints `diagonal135` in its own box, so its top edge runs from the first
 * stop to just past the 0.48 stop.
 */
export const mobileTabletHeaderTopEdgeStops = [
  ["0", mobileTabletHeaderGradientStops[0][1]],
  ["0.96", mobileTabletHeaderGradientStops[1][1]],
] as const;

export const homeGoLinkShopNowRoute = "/shop/brand-orbit-airways-1003?golinkContinue=1";

export { ShoppingBagIcon, HomeIcon };
