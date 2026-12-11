"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  startTransition,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_OFFERS_LIST_QUERY,
  fetchOffersList,
  offersListQueryKey,
} from "@/lib/query/offersQueries";
import { useSidebar } from "../context/SidebarContext";
import { appLinks } from "@/lib/appLinks";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  DollarLineIcon,
  GridIcon,
  GroupIcon,
  HorizontaLDots,
  ListIcon,
  LockIcon,
  PieChartIcon,
  ShootingStarIcon,
  TrophyIcon,
  VideoIcon,
} from "../icons/index";
import { usePermissions } from "@/hooks/usePermissions";
import type { Permission } from "@/lib/rbac";
import { marketsRoutePermission } from "@/lib/rbac/permissions";
import { meetsApiRoleFloor, type ApiRoleFloor } from "@/lib/rbac/roles";
import { filterHiddenAdminItems } from "@/config/featureFlags";
import AdminBrandMark from "@/components/common/AdminBrandMark";
import {
  ADMIN_OVERLAY_GAP_CLASS,
  publishAdminSidebarRight,
} from "@/lib/adminResponsive";

export type NavItem = {
  name: string;
  icon: React.ReactNode;
  path?: string;
  permission?: Permission;
  subItems?: {
    name: string;
    path: string;
    pro?: boolean;
    permission?: Permission;
    requireSuperadmin?: boolean;
    /**
     * Mirrors an API route gated `@Roles(floor)` + `@RequirePermission(...)`:
     * built-in tiers pass on rank alone, a custom role needs `permission`.
     */
    apiRoleFloor?: ApiRoleFloor;
  }[];
};

export const navItems: NavItem[] = [
  {
    icon: <GridIcon />,
    name: "Platform Dashboard",
    path: "/dashboard",
    permission: "dashboard:view",
  },
  {
    icon: <ListIcon />,
    name: "Platform Activity",
    path: "/activity",
    permission: "activity:view",
  },
  // Read-only, and the API allows every admin role (#2886): no permission.
  {
    icon: <ListIcon />,
    name: "Feature status",
    path: "/feature-status",
  },
  {
    icon: <LockIcon />,
    name: "Legal",
    path: "/legal",
    permission: "legal:view",
  },
  {
    icon: <LockIcon />,
    name: "Partner Program",
    path: "/partners",
    permission: "partner:view",
  },
  {
    icon: <GroupIcon />,
    name: "Users Management",
    subItems: [
      {
        name: "GoGoCash users",
        path: "/users",
        pro: false,
        permission: "users:view",
      },
      {
        // Founder, 10 Dec 2026: members waiting for their account deletion.
        // GET /user?deletion=pending is the users list's own Viewer route.
        name: "Deletion requests",
        path: "/users/deletion-requests",
        pro: false,
        permission: "users:view",
      },
      {
        name: "MyCashback users",
        path: "/users/mycashback",
        pro: false,
        permission: "users:view",
      },
      {
        // #2889: who owns a funded MyCashback account nobody is linked to.
        // Approver floor: Super Admin and Admin no longer list
        // withdraw:approve (#3113) but the API still admits them by rank.
        name: "MyCashback contested",
        path: "/users/mycashback/contested",
        pro: false,
        permission: "withdraw:approve",
        apiRoleFloor: "approver",
      },
      {
        name: "Membership",
        path: "/membership",
        pro: false,
        permission: "users:view",
      },
      {
        name: "Subscription",
        path: "/subscription",
        pro: false,
        permission: "users:view",
      },
      {
        name: "Credit score",
        path: "/credit-score",
        pro: false,
        permission: "users:view",
      },
      {
        name: "Referral",
        path: "/referral",
        pro: false,
        permission: "users:view",
      },
      {
        // Beside Referral rather than inside it: that page is about members who
        // joined, this one is about everyone who did not (A1).
        name: "Invite funnel",
        path: "/invite-funnel",
        pro: false,
        permission: "users:view",
      },
      {
        // Beside the funnel rather than inside it: the funnel is a report, this
        // is a work queue, and a queue buried in a report stops being worked
        // (A3).
        name: "Invite claims",
        path: "/invite-claims",
        pro: false,
        permission: "users:view",
      },
      {
        name: "Customer inbox",
        path: "/customer-inbox",
        pro: false,
        permission: "inbox:view",
      },
    ],
  },
  {
    icon: <LockIcon />,
    name: "Admin Management",
    subItems: [
      {
        name: "Users Admin",
        path: "/admin-users",
        pro: false,
        permission: "adminUsers:view",
      },
      {
        name: "Roles",
        path: "/roles",
        pro: false,
        permission: "adminUsers:manage",
      },
      // Superadmin-only on the API (`@Roles('superadmin')`); `adminUsers:manage`
      // is the only permission that gate matches exactly — see the report for
      // why no dedicated "superadmin ops" permission exists yet.
      {
        name: "Stuck Reservations",
        path: "/stuck-reservations",
        pro: false,
        permission: "adminUsers:manage",
      },
    ],
  },
  {
    icon: <ShootingStarIcon />,
    name: "Brands Management",
    subItems: [
      {
        name: "Create brand",
        path: "/brands/create-brand",
        pro: false,
        permission: "brands:manage",
      },
      {
        name: "Brands",
        path: "/brands",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Commission Management",
        path: "/brands?tab=commission",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Policy Management",
        path: "/brands?tab=policy",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "User tracking link",
        path: "/brands?tab=deeplink",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Shops (Shopee / Lazada)",
        path: "/shops",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Tracking liveness",
        path: "/brands/tracking-liveness",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Programme rules",
        path: "/brands/programme-rules",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Top brands",
        path: "/brands?tab=top-brands",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Landing rails",
        path: "/brands?tab=landing-rails",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Missing conversions",
        path: "/missing-orders",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Search Management",
        path: "/search-config",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Category",
        path: "/category",
        pro: false,
        permission: "brands:view",
      },
      {
        name: "Discover",
        path: "/discover",
        pro: false,
        permission: "brands:view",
      },
    ],
  },
  {
    icon: <DollarLineIcon />,
    name: "Withdraw Management",
    subItems: [
      {
        name: "Withdraw",
        path: "/withdraw",
        pro: false,
        permission: "withdraw:view",
      },
    ],
  },
  {
    icon: <LockIcon />,
    name: "Social Login",
    subItems: [
      // superadmin-only, matching the API's @Roles('superadmin'); see the
      // /auth-providers entry in lib/rbac/permissions.ts for why this permission.
      {
        name: "Availability",
        path: "/auth-providers",
        pro: false,
        permission: "adminUsers:manage",
      },
    ],
  },
  {
    icon: <PieChartIcon />,
    name: "Fee",
    subItems: [
      {
        name: "Fee Structure",
        path: "/fee",
        pro: false,
        permission: "fee:view",
      },
      // Filed beside the percentage it describes: this page decides the
      // sentence a member reads about their own payout. It asks users:view, as
      // its route does, like the other referral pages (#5537, founder decision
      // 4 Nov 2026).
      {
        name: "Referral programme",
        path: "/referral-programme",
        pro: false,
        permission: "users:view",
      },
    ],
  },
  {
    icon: <PieChartIcon />,
    name: "Markets",
    subItems: [
      // superadmin-only on the classic page, matching the API's
      // @Roles('superadmin') on the PATCH — same reasoning as the
      // /auth-providers entry above. Closing a market stops account placement
      // and releasing a brake opens payout intake. With the redesigned page on
      // (piece `markets`, #4263) every role reads it, as the route guard lets
      // them: `marketsRoutePermission` is the one answer for both.
      {
        name: "Markets",
        path: "/markets",
        pro: false,
        permission: marketsRoutePermission(),
      },
      {
        name: "Product access",
        path: "/product-access",
        pro: false,
        permission: "adminUsers:manage",
      },
    ],
  },
  {
    icon: <ArrowUpIcon />,
    name: "Conversion Management",
    subItems: [
      {
        name: "Conversion Lists",
        path: "/conversion",
        pro: false,
        permission: "conversion:view",
      },
      {
        name: "Created Conversion",
        path: "/conversion?tab=created",
        pro: false,
        permission: "conversion:view",
      },
      {
        // #2889: held conversions and the partner refresh, which used to
        // need a developer script.
        name: "Held conversions",
        path: "/conversion/held",
        pro: false,
        permission: "conversion:view",
      },
      {
        name: "Refresh from partner",
        path: "/conversion/refresh",
        pro: false,
        permission: "conversion:view",
      },
      {
        // #3130: orders with no member tag, per shop per week. Read only.
        name: "Untagged orders",
        path: "/conversion/untagged",
        pro: false,
        permission: "conversion:view",
      },
      {
        // #3131: partner notes on rejected orders the rules could not sort.
        // The list is HQ `viewer` on the API; choosing a type is gated on the
        // page (`approver` + conversion:manage).
        name: "Rejection notes",
        path: "/conversion/rejection-notes",
        pro: false,
        permission: "conversion:view",
      },
      // No "Add conversion" row (#3114): orders come only from partner
      // records, and the API refuses a hand-made one with 410.
      {
        name: "Transactions",
        path: "/transactions",
        pro: false,
        permission: "conversion:view",
      },
      {
        // Money the referral programme paid out. Filed with the other money
        // rows rather than under the referral screens, because the people who
        // open it are support and finance (#2605). It asks users:view, as its
        // route does, like the other referral pages (#5537).
        name: "Referral payouts",
        path: "/referral-payouts",
        pro: false,
        permission: "users:view",
      },
    ],
  },
  {
    icon: <VideoIcon />,
    name: "Banner Management",
    subItems: [
      {
        name: "Home Page Banner",
        path: "/banner",
        pro: false,
        permission: "banner:view",
      },
      {
        name: "Page Banners",
        path: "/banner/all-brand-page",
        pro: false,
        permission: "banner:view",
      },
      {
        name: "Modal popups",
        path: "/banner/modal-popups",
        pro: false,
        permission: "banner:view",
      },
      {
        name: "Popup status",
        path: "/banner/popup-history",
        pro: false,
        permission: "banner:view",
      },
      {
        // v2 Home engagement. Reachable while the app flags are off so preview
        // can seed a campaign or widget before FLASH_SALE_ENABLED /
        // FLOATING_WIDGET_ENABLED turn on.
        name: "Flash Sale",
        path: "/banner/flash-sale",
        pro: false,
        permission: "banner:view",
      },
      {
        name: "Floating widget",
        path: "/banner/floating-widget",
        pro: false,
        permission: "banner:view",
      },
    ],
  },
  {
    icon: <ListIcon />,
    name: "Catalog",
    permission: "catalog:view",
    subItems: [
      {
        name: "Overview",
        path: "/catalog",
        pro: false,
        permission: "catalog:view",
      },
      {
        name: "Banners",
        path: "/catalog/banners",
        pro: false,
        permission: "catalog:view",
      },
      {
        name: "Shops",
        path: "/catalog/shops",
        pro: false,
        permission: "catalog:view",
      },
      {
        name: "Products",
        path: "/catalog/products",
        pro: false,
        permission: "catalog:view",
      },
      {
        name: "Inventory",
        path: "/catalog/inventory",
        pro: false,
        permission: "inventory:view",
      },
      {
        name: "Orders",
        path: "/catalog/orders",
        pro: false,
        permission: "orders:view",
      },
    ],
  },
  {
    icon: <ListIcon />,
    name: "Coupon Management",
    subItems: [
      {
        name: "Coupon History",
        path: "/coupon",
        pro: false,
        permission: "coupon:view",
      },
      {
        name: "Withdraw Fee Coupons",
        path: "/coupon/withdraw-fee",
        pro: false,
        permission: "coupon:view",
      },
    ],
  },
  {
    icon: <ListIcon />,
    name: "Notifications",
    subItems: [
      {
        name: "Campaigns and email",
        path: "/notifications",
        pro: false,
        permission: "notification:view",
      },
    ],
  },
  {
    icon: <TrophyIcon />,
    name: "Quest Management",
    subItems: [
      { name: "Quest", path: "/quest", pro: false, permission: "quest:view" },
      {
        name: "Rewards and compensation",
        path: "/reward",
        pro: false,
        permission: "quest:view",
      },
      {
        name: "Create Points",
        path: "/points",
        pro: false,
        permission: "quest:view",
      },
      {
        name: "Sponsors",
        path: "/sponsors",
        pro: false,
        permission: "sponsor:view",
      },
    ],
  },
];

/** Secondary sidebar group; keep empty until more items belong under "Others".
 *  Its lines pass the same gates as `navItems`, and each asks its route's view
 *  permission (`routePermissions.guard.test.ts`). */
export const othersItems: NavItem[] = [];

export type NavSubItem = NonNullable<NavItem["subItems"]>[number];

/** Whether a sub-item's role gates admit this admin. The NEXT_PUBLIC_ENABLE_*
 *  gates run after it, over the whole list (`filterHiddenAdminItems`). Shared
 *  with the redesign frame's menu (`@/redesign/frame/frameNav`). */
export function isNavSubItemVisible(
  subItem: NavSubItem,
  check: (permission: Permission) => boolean,
  apiRole?: string | null,
): boolean {
  if (subItem.requireSuperadmin && apiRole !== "superadmin") {
    return false;
  }
  if (subItem.apiRoleFloor) {
    const permission = subItem.permission;
    return meetsApiRoleFloor(apiRole, subItem.apiRoleFloor, () =>
      permission ? check(permission) : false,
    );
  }
  return !subItem.permission || check(subItem.permission);
}

/** Hide nav entries the current role can't view (subitems filtered first; a
 *  section with subitems disappears once none of them are visible). */
function filterNav(
  items: NavItem[],
  check: (permission: Permission) => boolean,
  apiRole?: string | null,
): NavItem[] {
  return (
    items
      .map((item) => {
        const permitted = item.subItems?.filter((si) =>
          isNavSubItemVisible(si, check, apiRole),
        );
        // Drop pre-launch sub-items (Membership/Subscription/Credit score) whose
        // NEXT_PUBLIC_ENABLE_* flag is "0"; default-on so nothing changes unless a
        // flag is explicitly set. See @/config/featureFlags.
        return {
          ...item,
          subItems: permitted ? filterHiddenAdminItems(permitted) : undefined,
        };
      })
      .filter((item) => {
        if (item.subItems) return item.subItems.length > 0;
        return !item.permission || check(item.permission);
      })
      // A menu left with a single visible child is a dropdown that hides nothing,
      // so collapse it into a plain link straight to that page — the shape Legal
      // and Platform Dashboard already use. Keeping the PARENT name matters:
      // Social Login and Markets both have a child called "Availability", which
      // says nothing on its own. This runs LAST, after permission and feature-flag
      // filtering, so the survivor is always a page this role may already open.
      .map((item) =>
        item.subItems?.length === 1
          ? { ...item, path: item.subItems[0].path, subItems: undefined }
          : item,
      )
  );
}

function SidebarSubmenuLink({
  subItem,
  active,
  closeMobileSidebar,
}: {
  subItem: NavSubItem;
  active: boolean;
  closeMobileSidebar: () => void;
}) {
  const queryClient = useQueryClient();
  const prefetchOffersManagement = useCallback(() => {
    if (!subItem.path.startsWith("/brands")) return;
    void queryClient.prefetchQuery({
      queryKey: offersListQueryKey(DEFAULT_OFFERS_LIST_QUERY),
      queryFn: () => fetchOffersList(DEFAULT_OFFERS_LIST_QUERY),
      staleTime: 60_000,
    });
  }, [queryClient, subItem.path]);

  const className = `menu-dropdown-item ${active ? "menu-dropdown-item-active" : "menu-dropdown-item-inactive"}`;

  const badges = (
    <span className="ml-auto flex items-center gap-1">
      {subItem.pro && (
        <span
          className={`ml-auto ${active ? "menu-dropdown-badge-active" : "menu-dropdown-badge-inactive"} menu-dropdown-badge`}
        >
          pro
        </span>
      )}
    </span>
  );

  return (
    <Link
      href={subItem.path}
      onClick={closeMobileSidebar}
      onMouseEnter={prefetchOffersManagement}
      className={className}
    >
      {subItem.name}
      {badges}
    </Link>
  );
}

type Props = {
  isSubItemActive: (path: string) => boolean;
};

export default function AppSidebarContent({ isSubItemActive }: Props) {
  const {
    isExpanded,
    isMobileOpen,
    isHovered,
    setIsHovered,
    toggleMobileSidebar,
  } = useSidebar();
  const pathname = usePathname();
  // Owner, 2026-09-05: anything that has to sit beside the sidebar (the coupon editor's
  // content overlay) needs its live right edge: the width animates between 290
  // and 90. Phone/tablet More opens as a *right* drawer (off-canvas right when
  // closed); desktop stays left. Watching the box covers the whole 300ms
  // transition, which a state-derived number would miss.
  const sidebarRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = sidebarRef.current;
    if (!el) return;
    const publish = () => publishAdminSidebarRight(el);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    el.addEventListener("transitionend", publish);
    window.addEventListener("resize", publish);
    return () => {
      observer.disconnect();
      el.removeEventListener("transitionend", publish);
      window.removeEventListener("resize", publish);
      publishAdminSidebarRight(null);
    };
  }, []);
  const { can, apiRole } = usePermissions();
  const visibleNavItems = useMemo(
    () => filterNav(navItems, can, apiRole),
    [can, apiRole],
  );
  // The Others group passes the same gates as the main menu, so it never
  // offers a page the route guard refuses (#5537).
  const visibleOthersItems = useMemo(
    () => filterNav(othersItems, can, apiRole),
    [can, apiRole],
  );

  const [openSubmenu, setOpenSubmenu] = useState<{
    type: "main" | "others";
    index: number;
  } | null>(null);
  const [subMenuHeight, setSubMenuHeight] = useState<Record<string, number>>(
    {},
  );
  const subMenuRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const closeMobileSidebar = useCallback(() => {
    if (isMobileOpen) toggleMobileSidebar();
  }, [isMobileOpen, toggleMobileSidebar]);

  const isActive = useCallback((path: string) => path === pathname, [pathname]);

  const handleSubmenuToggle = useCallback(
    (index: number, menuType: "main" | "others") => {
      setOpenSubmenu((prevOpenSubmenu) => {
        if (
          prevOpenSubmenu &&
          prevOpenSubmenu.type === menuType &&
          prevOpenSubmenu.index === index
        ) {
          return null;
        }
        return { type: menuType, index };
      });
    },
    [],
  );

  useEffect(() => {
    startTransition(() => {
      let submenuMatched = false;
      (["main", "others"] as const).forEach((menuType) => {
        const items =
          menuType === "main" ? visibleNavItems : visibleOthersItems;
        items.forEach((nav, index) => {
          if (nav.subItems) {
            nav.subItems.forEach((subItem) => {
              if (isSubItemActive(subItem.path)) {
                setOpenSubmenu({
                  type: menuType,
                  index,
                });
                submenuMatched = true;
              }
            });
          }
        });
      });

      if (!submenuMatched) {
        setOpenSubmenu(null);
      }
    });
  }, [pathname, isSubItemActive, visibleNavItems, visibleOthersItems]);

  useEffect(() => {
    if (openSubmenu !== null) {
      const key = `${openSubmenu.type}-${openSubmenu.index}`;
      if (subMenuRefs.current[key]) {
        setSubMenuHeight((prevHeights) => ({
          ...prevHeights,
          [key]: subMenuRefs.current[key]?.scrollHeight || 0,
        }));
      }
    }
  }, [openSubmenu]);

  const renderMenuItems = (items: NavItem[], menuType: "main" | "others") => (
    <ul className="flex flex-col gap-4">
      {items.map((nav, index) => (
        <li key={nav.name}>
          {nav.subItems ? (
            <button
              type="button"
              onClick={() => handleSubmenuToggle(index, menuType)}
              className={`menu-item group ${
                openSubmenu?.type === menuType && openSubmenu?.index === index
                  ? "menu-item-active"
                  : "menu-item-inactive"
              } cursor-pointer ${
                !isExpanded && !isHovered
                  ? "lg:justify-center"
                  : "lg:justify-start"
              }`}
            >
              <span
                className={` ${
                  openSubmenu?.type === menuType && openSubmenu?.index === index
                    ? "menu-item-icon-active"
                    : "menu-item-icon-inactive"
                }`}
              >
                {nav.icon}
              </span>
              {(isExpanded || isHovered || isMobileOpen) && (
                <span className={`menu-item-text`}>{nav.name}</span>
              )}
              {(isExpanded || isHovered || isMobileOpen) && (
                <ChevronDownIcon
                  className={`ml-auto h-5 w-5 transition-transform duration-200 ${
                    openSubmenu?.type === menuType &&
                    openSubmenu?.index === index
                      ? "text-brand-500 rotate-180"
                      : ""
                  }`}
                />
              )}
            </button>
          ) : (
            nav.path && (
              <Link
                href={nav.path}
                onClick={closeMobileSidebar}
                className={`menu-item group ${
                  isActive(nav.path) ? "menu-item-active" : "menu-item-inactive"
                }`}
              >
                <span
                  className={`${
                    isActive(nav.path)
                      ? "menu-item-icon-active"
                      : "menu-item-icon-inactive"
                  }`}
                >
                  {nav.icon}
                </span>
                {(isExpanded || isHovered || isMobileOpen) && (
                  <span className={`menu-item-text`}>{nav.name}</span>
                )}
              </Link>
            )
          )}
          {nav.subItems && (isExpanded || isHovered || isMobileOpen) && (
            <div
              ref={(el) => {
                subMenuRefs.current[`${menuType}-${index}`] = el;
              }}
              className="overflow-hidden transition-all duration-300"
              style={{
                height:
                  openSubmenu?.type === menuType && openSubmenu?.index === index
                    ? `${subMenuHeight[`${menuType}-${index}`] ?? 0}px`
                    : "0px",
              }}
            >
              <ul className="mt-2 ml-9 space-y-1">
                {nav.subItems.map((subItem) => (
                  <li key={subItem.path}>
                    <SidebarSubmenuLink
                      subItem={subItem}
                      active={isSubItemActive(subItem.path)}
                      closeMobileSidebar={closeMobileSidebar}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <aside
      ref={sidebarRef}
      className={`fixed right-0 left-auto z-50 flex h-auto flex-col overflow-hidden border-l border-gray-200 bg-white px-5 text-gray-900 transition-all duration-300 ease-in-out lg:top-0 lg:right-auto lg:bottom-auto lg:left-0 lg:mt-0 lg:h-screen lg:overflow-visible lg:border-r lg:border-l-0 dark:border-gray-800 dark:bg-gray-900 dark:text-white ${ADMIN_OVERLAY_GAP_CLASS} ${
        isExpanded || isMobileOpen
          ? "w-[290px]"
          : isHovered
            ? "w-[290px]"
            : "w-[90px]"
      } ${isMobileOpen ? "translate-x-0" : "translate-x-full"} lg:translate-x-0`}
      onMouseEnter={() => !isExpanded && setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      data-admin-overlay-edge={isMobileOpen ? "right" : undefined}
    >
      <div
        className={`hidden py-8 lg:flex ${
          !isExpanded && !isHovered ? "lg:justify-center" : "justify-start"
        }`}
      >
        <Link
          href="/dashboard"
          className="flex min-w-0 items-center transition-opacity duration-200 ease-out hover:opacity-90"
          onClick={closeMobileSidebar}
          aria-label="GoGoCash Admin"
        >
          <AdminBrandMark compact={!isExpanded && !isHovered} />
        </Link>
      </div>
      <div className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pt-3 duration-300 ease-linear lg:pt-0">
        <nav className="mb-6">
          <div className="flex flex-col gap-4">
            <div>
              <h2
                className={`mb-4 flex text-xs leading-[20px] text-gray-400 uppercase ${
                  !isExpanded && !isHovered
                    ? "lg:justify-center"
                    : "justify-start"
                }`}
              >
                {isExpanded || isHovered || isMobileOpen ? (
                  "Menu"
                ) : (
                  <HorizontaLDots />
                )}
              </h2>
              {renderMenuItems(visibleNavItems, "main")}
            </div>

            {visibleOthersItems.length > 0 && (
              <div className="">
                <h2
                  className={`mb-4 flex text-xs leading-[20px] text-gray-400 uppercase ${
                    !isExpanded && !isHovered
                      ? "lg:justify-center"
                      : "justify-start"
                  }`}
                >
                  {isExpanded || isHovered || isMobileOpen ? (
                    "Others"
                  ) : (
                    <HorizontaLDots />
                  )}
                </h2>
                {renderMenuItems(visibleOthersItems, "others")}
              </div>
            )}

            {/* External link: Open Customer App in a new tab */}
            <div className="mt-4 border-t border-gray-200 pt-4 dark:border-gray-800">
              <a
                href={appLinks.home()}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
                title="Open Customer App in new tab"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="h-5 w-5 shrink-0"
                >
                  <path d="M4.25 5A2.25 2.25 0 0 0 2 7.25v2a.75.75 0 0 0 1.5 0v-2a.75.75 0 0 1 .75-.75h2a.75.75 0 0 0 0-1.5h-2ZM13.75 5a.75.75 0 0 0 0 1.5h2a.75.75 0 0 1 .75.75v2a.75.75 0 0 0 1.5 0v-2A2.25 2.25 0 0 0 15.75 5h-2ZM3.5 13.75a.75.75 0 0 0-1.5 0v-.5a2.25 2.25 0 0 0 2.25 2.25h2a.75.75 0 0 0 0-1.5h-2a.75.75 0 0 1-.75-.75v.5ZM17.25 12.75a.75.75 0 0 0-1.5 0v1a.75.75 0 0 1-.75.75h-2a.75.75 0 0 0 0 1.5h2a2.25 2.25 0 0 0 2.25-2.25v-1ZM7 8.75A1.75 1.75 0 0 1 8.75 7h2.5A1.75 1.75 0 0 1 13 8.75v2.5A1.75 1.75 0 0 1 11.25 13h-2.5A1.75 1.75 0 0 1 7 11.25v-2.5Z" />
                </svg>
                {(isExpanded || isHovered || isMobileOpen) && (
                  <span className="flex-1 whitespace-nowrap">
                    Open Customer App
                  </span>
                )}
                {(isExpanded || isHovered || isMobileOpen) && (
                  <span className="text-xs text-gray-400 group-hover:text-gray-500">
                    ↗
                  </span>
                )}
              </a>
            </div>
          </div>
        </nav>
      </div>
    </aside>
  );
}
