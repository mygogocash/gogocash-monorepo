import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import BannerSubNav from "@/components/banner/BannerSubNav";
import FlashSaleManager from "@/components/flash-sale/FlashSaleManager";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import FlashSalePage from "@/redesign/flash-sale/FlashSalePage";
import type { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Flash sale | GoGoCash Admin",
  description:
    "Schedule time-boxed Flash Sale campaigns of existing coupons and brands for v2 Home.",
};

const items: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Home Page Banner", href: "/banner" },
  { label: "Flash Sale" },
];

/**
 * Flash Sale — classic manager, or redesign tab 51 (#4240) when
 * `NEXT_PUBLIC_ADMIN_DESIGN_MIX` includes `flash-sale`.
 */
export default async function BannerFlashSalePage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("flash-sale")) return <FlashSalePage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Flash Sale" items={items} />
      <div className="space-y-6">
        <BannerSubNav />
        <FlashSaleManager />
      </div>
    </div>
  );
}
