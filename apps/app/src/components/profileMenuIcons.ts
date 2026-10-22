import { type ComponentType } from "react";

import {
  BadgeCheck as BadgeCheckIcon,
  Bell as ActivityIcon,
  BookOpen as BookOpenIcon,
  CircleHelp as HelpIcon,
  FileQuestion as MissingOrdersIcon,
  FileText as FileTextIcon,
  ReceiptText as SpendIcon,
  Globe2 as GlobeIcon,
  Heart as HeartIcon,
  ShieldCheck as ShieldCheckIcon,
  SlidersHorizontal as SlidersHorizontalIcon,
  Star as GoGoPassIcon,
  Trophy as QuestIcon,
  UserPlus as InviteIcon,
  Smartphone as SmartphoneIcon,
  UserRound as ProfileIcon,
  WalletCards as WalletIcon,
} from "@mobile/theme/icons";

export type ProfileMenuIcon = ComponentType<{ color?: string; size?: number; strokeWidth?: number }>;

// Single source of truth for profile-menu row icons, shared by the desktop account
// rail (AccountPageShell) and the header dropdown (CustomerProfileMenu) so both match
// the web sidebar (SubProfile)/popover (ProfileHeaderPopperContent). Keyed by the
// canonical English label from profileHubMenuItems.
const PROFILE_MENU_ICONS: Record<string, ProfileMenuIcon> = {
  Activity: ActivityIcon,
  // Phone-only row (CustomerProfileScreen), shown where the home-screen widget exists.
  "Home screen widget": SmartphoneIcon,
  "Age Verification": BadgeCheckIcon,
  "Connect with GoGoCash": GlobeIcon,
  // Founder call 2026-08-14: sliders, not a shield. It shared the shield with Privacy
  // Notice, so the icons told a member nothing about which row does what — and this is
  // the one row here that CHANGES something rather than opening a document.
  "Consent Preferences": SlidersHorizontalIcon,
  /*
   * The question mark, matching the one the FAQ accordion puts beside every question on
   * the page this row opens (owner call 2026-08-17, swapping the two after seeing them
   * in preview). Help Center takes the book below, so the two rows still read apart —
   * the point Consent Preferences was moved off Privacy Notice's shield for.
   */
  FAQs: HelpIcon,
  "Favorite Brands": HeartIcon,
  // #1344 — parent row fronting every legal destination.
  "GoGoCash Terms and Conditions": FileTextIcon,
  "GoGoQuest History": QuestIcon,
  GoGoTrack: ShieldCheckIcon,
  "Help Center": BookOpenIcon,
  GoGoPass: GoGoPassIcon,
  "Invite your Friends": InviteIcon,
  "Missing Orders": MissingOrdersIcon,
  GoGoSpend: SpendIcon,
  "My Wallet": WalletIcon,
  Profile: ProfileIcon,
  "Privacy Notice": ShieldCheckIcon,
  "Privacy Policy": ShieldCheckIcon,
  "Terms of Service": FileTextIcon,
};

export function getProfileMenuIcon(label: string): ProfileMenuIcon {
  return PROFILE_MENU_ICONS[label] ?? FileTextIcon;
}
