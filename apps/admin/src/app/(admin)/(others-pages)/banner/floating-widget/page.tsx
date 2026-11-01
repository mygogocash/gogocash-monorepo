import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import BannerSubNav from "@/components/banner/BannerSubNav";
import FloatingWidgetSetForm from "@/components/floating-widget/FloatingWidgetSetForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import FloatingWidgetPage from "@/redesign/floating-widget/FloatingWidgetPage";
import type { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Floating widget | GoGoCash Admin",
  description:
    "Configure the draggable floating widget on the v2 Home screen, per market.",
};

const items: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Home Page Banner", href: "/banner" },
  { label: "Floating widget" },
];

export default async function BannerFloatingWidgetPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign tab 56 (#4245), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=floating-widget.
  if (isAdminDesignMixOn("floating-widget")) return <FloatingWidgetPage />;
  return (
    <div>
      <PageBreadcrumb pageTitle="Floating widget" items={items} />
      <div className="space-y-6">
        <BannerSubNav />
        <div className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
          <FloatingWidgetSetForm />
        </div>
      </div>
    </div>
  );
}
