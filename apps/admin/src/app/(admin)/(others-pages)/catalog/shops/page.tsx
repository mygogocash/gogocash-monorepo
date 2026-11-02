import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import StoreShopsPage from "@/redesign/store-shops/StoreShopsPage";

export default function CatalogShopsPage() {
  // Redesign tab 67 (#4258), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-shops.
  if (isAdminDesignMixOn("store-shops")) return <StoreShopsPage />;
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Catalog Shops"
        items={[
          { label: "Home", href: "/" },
          { label: "Catalog", href: "/catalog" },
          { label: "Shops" },
        ]}
      />
      <CatalogManagementClient section="shops" />
    </div>
  );
}
