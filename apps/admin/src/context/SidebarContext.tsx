"use client";
import React, { createContext, useContext, useState, useEffect } from "react";

/** Matches Tailwind `lg` / header hamburger: overlay drawer below this width. */
export const ADMIN_DESKTOP_NAV_MIN_PX = 1024;

export function isAdminOverlayNav(widthPx: number): boolean {
  return widthPx < ADMIN_DESKTOP_NAV_MIN_PX;
}

type SidebarContextType = {
  isExpanded: boolean;
  isMobileOpen: boolean;
  isHovered: boolean;
  activeItem: string | null;
  openSubmenu: string | null;
  toggleSidebar: () => void;
  toggleMobileSidebar: () => void;
  setIsHovered: (isHovered: boolean) => void;
  setActiveItem: (item: string | null) => void;
  toggleSubmenu: (item: string) => void;
};

const SidebarContext = createContext<SidebarContextType | undefined>(undefined);

export const useSidebar = () => {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider");
  }
  return context;
};

export const SidebarProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [isExpanded, setIsExpanded] = useState(true);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  /** False until after mount so SSR + first client render match (avoids sidebar submenu hydration mismatch). */
  const [layoutReady, setLayoutReady] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [activeItem, setActiveItem] = useState<string | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);

  useEffect(() => {
    const update = () => {
      setIsMobile(isAdminOverlayNav(window.innerWidth));
    };
    update();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- layout flags only valid after window exists
    setLayoutReady(true);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  useEffect(() => {
    if (!layoutReady) return;
    if (!isMobile) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- close mobile drawer when viewport is desktop
      setIsMobileOpen(false);
    }
  }, [isMobile, layoutReady]);

  /** Prevent background scroll when the mobile drawer is open (iOS / Android). */
  useEffect(() => {
    if (!layoutReady || !isMobileOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isMobileOpen, layoutReady]);

  /** Close drawer on Escape (accessibility). */
  useEffect(() => {
    if (!isMobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsMobileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMobileOpen]);

  const toggleSidebar = () => {
    setIsExpanded((prev) => !prev);
  };

  const toggleMobileSidebar = () => {
    setIsMobileOpen((prev) => !prev);
  };

  const toggleSubmenu = (item: string) => {
    setOpenSubmenu((prev) => (prev === item ? null : item));
  };

  return (
    <SidebarContext.Provider
      value={{
        isExpanded: layoutReady && isMobile ? false : isExpanded,
        isMobileOpen,
        isHovered,
        activeItem,
        openSubmenu,
        toggleSidebar,
        toggleMobileSidebar,
        setIsHovered,
        setActiveItem,
        toggleSubmenu,
      }}
    >
      {children}
    </SidebarContext.Provider>
  );
};
