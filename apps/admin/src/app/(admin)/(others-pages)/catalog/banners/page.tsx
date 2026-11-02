import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import StoreBannersPage from "@/redesign/store-banners/StoreBannersPage";

export default function CatalogBannersPage() {
  // Redesign tab 66 (#4257), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-banners.
  if (isAdminDesignMixOn("store-banners")) return <StoreBannersPage />;
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Catalog Banners"
        items={[
          { label: "Home", href: "/" },
          { label: "Catalog", href: "/catalog" },
          { label: "Banners" },
        ]}
      />
      <CatalogManagementClient section="banners" />
    </div>
  );
}
