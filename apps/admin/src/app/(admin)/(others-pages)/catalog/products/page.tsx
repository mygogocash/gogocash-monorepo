import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import StoreProductsPage from "@/redesign/store-products/StoreProductsPage";

export default function CatalogProductsPage() {
  // Redesign tab 68 (#4259), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-products.
  if (isAdminDesignMixOn("store-products")) return <StoreProductsPage />;

  return (
    <div>
      <PageBreadcrumb
        pageTitle="Catalog Products"
        items={[
          { label: "Home", href: "/" },
          { label: "Catalog", href: "/catalog" },
          { label: "Products" },
        ]}
      />
      <CatalogManagementClient section="products" />
    </div>
  );
}
