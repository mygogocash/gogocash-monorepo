import AdminUsersTable from "@/components/admin/AdminUsersTable";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import AdminManagementTabs from "@/components/admin/AdminManagementTabs";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import AdminUsersRedesignPage from "@/redesign/admin-users/AdminUsersPage";

export const metadata: Metadata = {
  title: "Admin users | GoGoCash Admin",
};

export default async function AdminUsersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 76 (#4268), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=admin-users.
  if (isAdminDesignMixOn("admin-users")) return <AdminUsersRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb pageTitle="Admin Users" />
      <div className="mt-6 space-y-6">
        <AdminManagementTabs />
        <AdminUsersTable />
      </div>
    </div>
  );
}
