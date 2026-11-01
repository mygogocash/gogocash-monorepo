import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import WithdrawFeeCouponTable from "@/components/coupon/WithdrawFeeCouponTable";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import FeeCouponsPage from "@/redesign/fee-coupons/FeeCouponsPage";

export const metadata: Metadata = {
  title: "Withdraw Fee Coupons | GoGoCash Admin",
};

export default async function WithdrawFeeCouponPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign tab 49 (#4238), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=fee-coupons.
  if (isAdminDesignMixOn("fee-coupons")) return <FeeCouponsPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Withdraw Fee Coupons" />
      <WithdrawFeeCouponTable />
    </div>
  );
}
