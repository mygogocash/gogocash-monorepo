import { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ProductAccessPanel from "@/components/product-access/ProductAccessPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import RedesignedProductAccessPage from "@/redesign/product-access/ProductAccessPage";

export const metadata: Metadata = {
  title: "Product access | GoGoCash Admin",
};

export default async function ProductAccessPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 29 (#4215), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=product-access.
  if (isAdminDesignMixOn("product-access")) {
    return <RedesignedProductAccessPage />;
  }
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Product access"
        items={[
          { label: "Home", href: "/" },
          { label: "Markets", href: "/markets" },
          { label: "Product access" },
        ]}
      />
      <div className="space-y-6">
        <ProductAccessPanel />
      </div>
    </div>
  );
}
