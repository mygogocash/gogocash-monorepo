import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import ReferralProgrammeForm from "@/components/referral/ReferralProgrammeForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ReferralOfferPage from "@/redesign/referral-offer/ReferralOfferPage";

export const metadata: Metadata = {
  title: "Referral programme | GoGoCash admin",
};

export default async function ReferralProgrammePage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign tab 45 (#4234), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-offer.
  if (isAdminDesignMixOn("referral-offer")) return <ReferralOfferPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Referral programme" />
      <ReferralProgrammeForm />
    </div>
  );
}
