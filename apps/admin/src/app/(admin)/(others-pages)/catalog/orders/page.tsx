import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import StoreOrdersPage from "@/redesign/store-orders/StoreOrdersPage";

export default function CatalogOrdersPage() {
  // Redesign tab 70 (#4261), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-orders.
  if (isAdminDesignMixOn("store-orders")) return <StoreOrdersPage />;
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Commerce Orders"
        items={[
          { label: "Home", href: "/" },
          { label: "Catalog", href: "/catalog" },
          { label: "Orders" },
        ]}
      />
      <CatalogManagementClient section="orders" />
    </div>
  );
}
