import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import InventoryPage from "@/redesign/store-inventory/InventoryPage";

export default function CatalogInventoryPage() {
  // Redesign tab 69 (#4260), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-inventory.
  if (isAdminDesignMixOn("store-inventory")) return <InventoryPage />;
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Catalog Inventory"
        items={[
          { label: "Home", href: "/" },
          { label: "Catalog", href: "/catalog" },
          { label: "Inventory" },
        ]}
      />
      <CatalogManagementClient section="inventory" />
    </div>
  );
}
