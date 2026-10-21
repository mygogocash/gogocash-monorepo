import ProgrammeRulesReport from "@/components/offer/ProgrammeRulesReport";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Programme rules | GoGoCash Admin",
};

/** #3130 slice D: live programmes and their promotion rules, read only. */
export default async function ProgrammeRulesPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Programme rules"
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: "Programme rules" },
        ]}
      />
      <div className="mt-6">
        <ProgrammeRulesReport />
      </div>
    </div>
  );
}
