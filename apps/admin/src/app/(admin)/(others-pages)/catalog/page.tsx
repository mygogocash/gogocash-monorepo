import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import StoreOverviewPage from "@/redesign/store-overview/StoreOverviewPage";

export default function CatalogPage() {
  // Redesign tab 65 (#4256), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-overview.
  if (isAdminDesignMixOn("store-overview")) return <StoreOverviewPage />;
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Catalog"
        items={[{ label: "Home", href: "/" }, { label: "Catalog" }]}
      />
      <CatalogManagementClient section="overview" />
    </div>
  );
}
