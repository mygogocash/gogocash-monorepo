"use client";

import SectionSubNav, {
  type SectionSubNavItem,
} from "@/components/layout/SectionSubNav";

const NAV: SectionSubNavItem[] = [
  { href: "/banner", label: "Home Page Banner" },
  { href: "/banner/all-brand-page", label: "Page Banners" },
  { href: "/banner/modal-popups", label: "Modal popups" },
  { href: "/banner/popup-history", label: "Popup status" },
  { href: "/banner/flash-sale", label: "Flash Sale" },
  { href: "/banner/floating-widget", label: "Floating widget" },
];

export default function BannerSubNav() {
  return <SectionSubNav items={NAV} />;
}
