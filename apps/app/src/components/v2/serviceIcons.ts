import {
  Gift,
  Grid2X2,
  Heart,
  Link2,
  Plane,
  Search,
  Star,
  Store,
  Tag,
  Trophy,
  UserPlus,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";

/** One glyph per registry service id; unknown ids fall back to More. */
const SERVICE_ICONS: Record<string, IconComponent> = {
  shop: Store,
  travel: Plane,
  deals: Tag,
  quest: Trophy,
  favorite: Heart,
  golink: Link2,
  more: Grid2X2,
  membership: Gift,
  gototrack: Search,
  spend: Wallet,
  "credit-score": Star,
  referral: UserPlus,
};

export function serviceIcon(id: string): IconComponent {
  return SERVICE_ICONS[id] ?? Grid2X2;
}
