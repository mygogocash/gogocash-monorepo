import { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ProductAccessPanel from "@/components/product-access/ProductAccessPanel";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Product access | GoGoCash Admin",
};

export default async function ProductAccessPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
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
