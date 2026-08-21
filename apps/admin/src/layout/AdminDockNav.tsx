"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { isAdminOverlayNav, useSidebar } from "@/context/SidebarContext";
import { usePermissions } from "@/hooks/usePermissions";
import type { Permission } from "@/lib/rbac";
import {
  DollarLineIcon,
  GridIcon,
  GroupIcon,
  HorizontaLDots,
  ShootingStarIcon,
} from "@/icons/index";

export const ADMIN_DOCK_SHORTCUTS: ReadonlyArray<{
  name: string;
  path: string;
  permission: Permission;
  icon: ReactNode;
}> = [
  {
    name: "Dashboard",
    path: "/dashboard",
    permission: "dashboard:view",
    icon: <GridIcon />,
  },
  {
    name: "Users",
    path: "/users",
    permission: "users:view",
    icon: <GroupIcon />,
  },
  {
    name: "Brands",
    path: "/brands",
    permission: "brands:view",
    icon: <ShootingStarIcon />,
  },
  {
    name: "Withdraw",
    path: "/withdraw",
    permission: "withdraw:view",
    icon: <DollarLineIcon />,
  },
];

function pathIsActive(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}

export default function AdminDockNav() {
  const [showDock, setShowDock] = useState(false);
  const pathname = usePathname();
  const { can } = usePermissions();
  const { isMobileOpen, toggleMobileSidebar } = useSidebar();

  useEffect(() => {
    const update = () => {
      setShowDock(isAdminOverlayNav(window.innerWidth));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  if (!showDock) return null;

  const shortcuts = ADMIN_DOCK_SHORTCUTS.filter((item) => can(item.permission));
  const closeOverlay = () => {
    if (isMobileOpen) toggleMobileSidebar();
  };

  return (
    <nav
      aria-label="Daily shortcuts"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom,0px)] lg:hidden dark:border-gray-800 dark:bg-gray-900"
    >
      <ul className="flex items-stretch">
        {shortcuts.map((item) => {
          const active = pathIsActive(pathname, item.path);
          return (
            <li key={item.path} className="min-w-0 flex-1">
              <Link
                href={item.path}
                aria-current={active ? "page" : undefined}
                onClick={closeOverlay}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 px-1 py-2 text-[11px] font-medium ${
                  active
                    ? "text-brand-600 dark:text-brand-400"
                    : "text-gray-500 dark:text-gray-400"
                }`}
              >
                <span className="[&>svg]:h-5 [&>svg]:w-5" aria-hidden>
                  {item.icon}
                </span>
                {item.name}
              </Link>
            </li>
          );
        })}
        <li className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={isMobileOpen}
            onClick={toggleMobileSidebar}
            className={`flex min-h-[44px] w-full flex-col items-center justify-center gap-0.5 px-1 py-2 text-[11px] font-medium ${
              isMobileOpen
                ? "text-brand-600 dark:text-brand-400"
                : "text-gray-500 dark:text-gray-400"
            }`}
          >
            <span className="[&>svg]:h-5 [&>svg]:w-5" aria-hidden>
              <HorizontaLDots />
            </span>
            More
          </button>
        </li>
      </ul>
    </nav>
  );
}
