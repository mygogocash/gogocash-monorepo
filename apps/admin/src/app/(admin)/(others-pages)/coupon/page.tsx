import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CouponTable from "@/components/coupon/CouponTable";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import CouponsPage from "@/redesign/coupons/CouponsPage";
import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Coupon History | GoGoCash Admin",
};

export default async function CouponPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 48 (#4237), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=coupons.
  if (isAdminDesignMixOn("coupons")) return <CouponsPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Coupon History" />
      <CouponTable />
    </div>
  );
}
