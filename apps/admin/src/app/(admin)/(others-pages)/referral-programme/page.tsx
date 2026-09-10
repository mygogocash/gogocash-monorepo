import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import ReferralProgrammeForm from "@/components/referral/ReferralProgrammeForm";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Referral programme | GoGoCash admin",
};

export default async function ReferralProgrammePage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  return (
    <div>
      <PageBreadcrumb pageTitle="Referral programme" />
      <ReferralProgrammeForm />
    </div>
  );
}
