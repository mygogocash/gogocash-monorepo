"use client";

import dynamic from "next/dynamic";
import { useSidebar } from "@/context/SidebarContext";
import AppHeader from "@/layout/AppHeader";
import AppSidebar from "@/layout/AppSidebar";
import Backdrop from "@/layout/Backdrop";
import AuthGuard from "@/components/auth/AuthGuard";
import RoutePermissionGuard from "@/components/auth/RoutePermissionGuard";
import PageTransition from "@/components/PageTransition";
import AdminDockNav from "@/layout/AdminDockNav";
import AdminWebMcpRoot from "@/components/webmcp/AdminWebMcpRoot";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { ADMIN_DOCK_CONTENT_PAD_CLASS } from "@/lib/adminResponsive";
import RememberLastPage from "@/components/RememberLastPage";
import React, { Suspense, use } from "react";

/**
 * Redesign chrome stays out of the classic first-load graph. Production and
 * the Perf budgets admin check build with `NEXT_PUBLIC_ADMIN_DESIGN_MIX`
 * empty (fail-closed); a static import of AdminFrame still shipped motion,
 * the command palette and the kit Dialog on every page. Preview / `all` still
 * loads these chunks as soon as the piece is on.
 */
const AdminFrame = dynamic(() => import("@/redesign/frame/AdminFrame"));
// With the frame on, fetch its chunk while AuthGuard waits on the session,
// not after it, so a hard load goes from "Loading…" straight to the frame
// (#5841 review round 1, L-2). A failed fetch is left to the render's own
// import above to report; this call only must not reject unhandled.
if (isAdminDesignMixOn("frame")) {
  void import("@/redesign/frame/AdminFrame").catch(() => undefined);
}
const CarriedToast = dynamic(
  () => import("@/redesign/create-brand/CarriedToast"),
);

type RouteParams = Record<string, string | string[] | undefined>;

type AdminLayoutProps = {
  children: React.ReactNode;
  params: Promise<RouteParams>;
};

export default function AdminLayout(props: AdminLayoutProps) {
  // Redesign Page 1 (#3508): the new frame behind NEXT_PUBLIC_ADMIN_DESIGN_MIX,
  // off on every lane. The old frame below is untouched while it is off.
  return (
    <>
      <Suspense fallback={null}>
        <RememberLastPage />
      </Suspense>
      {isAdminDesignMixOn("frame") ? (
        <AdminFrameLayout {...props} />
      ) : (
        <LegacyAdminLayout {...props} />
      )}
      {/* #3513: Create brand's toast (and a join's Undo) on whichever page
          Create brand lands, classic or redesigned. */}
      {isAdminDesignMixOn("create-brand") ? <CarriedToast /> : null}
    </>
  );
}

function AdminFrameLayout({ children, params }: AdminLayoutProps) {
  use(params);
  return (
    <AuthGuard>
      <AdminFrame>{children}</AdminFrame>
      <AdminWebMcpRoot />
    </AuthGuard>
  );
}

function LegacyAdminLayout({ children, params }: AdminLayoutProps) {
  use(params);
  const { isExpanded, isHovered, isMobileOpen } = useSidebar();

  // Dynamic class for main content margin based on sidebar state
  const mainContentMargin = isMobileOpen
    ? "ml-0"
    : isExpanded || isHovered
      ? "lg:ml-[290px]"
      : "lg:ml-[90px]";

  return (
    <AuthGuard>
      <div className="min-h-[100dvh] min-h-screen xl:flex">
        {/* Sidebar and Backdrop */}
        <AppSidebar />
        <Backdrop />
        {/* Main Content Area */}
        <div
          className={`min-w-0 flex-1 transition-all duration-300 ease-in-out ${mainContentMargin}`}
        >
          {/* Header: must stay outside overflow-x-hidden so sticky positioning works */}
          <AppHeader />
          {/* Page Content — clip horizontal overflow here only. The page's one
              main landmark, as the redesign frame's is (#5728 review round 2, L3). */}
          <main
            className={`mx-auto w-full max-w-screen-2xl min-w-0 overflow-x-hidden px-3 pt-4 sm:px-4 md:px-6 md:pt-6 ${ADMIN_DOCK_CONTENT_PAD_CLASS}`}
          >
            <RoutePermissionGuard>
              <PageTransition>{children}</PageTransition>
            </RoutePermissionGuard>
          </main>
        </div>
        <AdminDockNav />
      </div>
      <AdminWebMcpRoot />
    </AuthGuard>
  );
}
