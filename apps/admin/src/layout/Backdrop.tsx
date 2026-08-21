import { useSidebar } from "@/context/SidebarContext";
import { ADMIN_OVERLAY_GAP_CLASS } from "@/lib/adminResponsive";
import React from "react";

const Backdrop: React.FC = () => {
  const { isMobileOpen, toggleMobileSidebar } = useSidebar();

  if (!isMobileOpen) return null;

  return (
    <div
      className={`fixed inset-x-0 z-40 touch-none bg-gray-900/50 lg:hidden dark:bg-black/60 ${ADMIN_OVERLAY_GAP_CLASS}`}
      onClick={toggleMobileSidebar}
      role="presentation"
      aria-hidden
    />
  );
};

export default Backdrop;
