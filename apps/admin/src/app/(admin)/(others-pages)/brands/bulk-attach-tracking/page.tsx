import BulkAttachTrackingClient from "@/components/brand/BulkAttachTrackingClient";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import BulkAttachPage from "@/redesign/bulk-attach/BulkAttachPage";

export default function BulkAttachTrackingPage() {
  // Redesign tab 43 (#4231), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=bulk-attach.
  if (isAdminDesignMixOn("bulk-attach")) return <BulkAttachPage />;
  return <BulkAttachTrackingClient />;
}
