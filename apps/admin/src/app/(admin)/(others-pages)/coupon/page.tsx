import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CouponTable from "@/components/coupon/CouponTable";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import CouponsPage from "@/redesign/coupons/CouponsPage";
import { Metadata } from "next";
import { Suspense } from "react";

export const metadata: Metadata = {
  title: "Coupon history | GoGoCash Admin",
};

export default async function CouponPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 48 (#4237), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=coupons.
  // It reads its list view from the address (useSearchParams), so it renders
  // inside a Suspense boundary, as the other address-driven pages do.
  if (isAdminDesignMixOn("coupons")) {
    return (
      <Suspense fallback={null}>
        <CouponsPage />
      </Suspense>
    );
  }
  return (
    <div>
      <PageBreadcrumb pageTitle="Coupon History" />
      <CouponTable />
    </div>
  );
}
