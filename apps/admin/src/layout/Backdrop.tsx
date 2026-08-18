import { useSidebar } from "@/context/SidebarContext";
import React from "react";

const Backdrop: React.FC = () => {
  const { isMobileOpen, toggleMobileSidebar } = useSidebar();

  if (!isMobileOpen) return null;

  return (
    <div
      className="fixed inset-0 z-40 touch-none bg-gray-900/50 lg:hidden dark:bg-black/60"
      onClick={toggleMobileSidebar}
      role="presentation"
      aria-hidden
    />
  );
};

export default Backdrop;
