import { filterHiddenAdminItems } from "@/config/featureFlags";
import {
  isNavSubItemVisible,
  navItems,
  type NavSubItem,
} from "@/layout/AppSidebarContent";
import type { Permission } from "@/lib/rbac";

import type { FrameIconName } from "./frameIcons";

/**
 * The admin frame's menu (#3508): six sections, each a list of titled groups.
 * Sections, groups, order, labels and icons follow the board's `SECTIONS`
 * (`docs/design/admin-redesign/canvas/project/Main.dc.html`, 14 Oct 2026).
 * Paths come from today's sidebar (`navItems`): every sidebar page sits in
 * exactly one frame item and no frame item invents a route (frameNav.test.ts
 * pins both). Permissions are not copied here; `visibleFrameSections` asks the
 * sidebar's own entry for each path.
 */

export type FrameSectionKey =
  "home" | "money" | "members" | "brands" | "growth" | "settings";
export type FrameNavItem = { label: string; path: string; icon: FrameIconName };
export type FrameNavGroup = { title: string; items: FrameNavItem[] };
export type FrameNavSection = {
  key: FrameSectionKey;
  label: string;
  icon: FrameIconName;
  groups: FrameNavGroup[];
};

export const FRAME_SECTIONS: readonly FrameNavSection[] = [
  {
    key: "home",
    label: "Overview",
    icon: "home",
    groups: [
      {
        title: "Overview",
        items: [
          { label: "Platform dashboard", path: "/dashboard", icon: "chart" },
          { label: "Platform activity", path: "/activity", icon: "pulse" },
          { label: "Feature status", path: "/feature-status", icon: "flag" },
        ],
      },
    ],
  },
  {
    key: "money",
    label: "Money",
    icon: "wallet",
    groups: [
      {
        title: "Payouts",
        items: [
          { label: "Withdraw", path: "/withdraw", icon: "wallet" },
          {
            label: "Referral payouts",
            path: "/referral-payouts",
            icon: "gift",
          },
          {
            label: "Stuck reservations",
            path: "/stuck-reservations",
            icon: "lock",
          },
        ],
      },
      {
        title: "Conversions",
        items: [
          { label: "Conversion lists", path: "/conversion", icon: "swap" },
          {
            label: "Created conversions",
            path: "/conversion?tab=created",
            icon: "plus",
          },
          {
            label: "Held conversions",
            path: "/conversion/held",
            icon: "clock",
          },
          {
            label: "Untagged orders",
            path: "/conversion/untagged",
            icon: "tag",
          },
          {
            label: "Refresh from partner",
            path: "/conversion/refresh",
            icon: "refresh",
          },
          // Added since the board (#3131): partner notes on rejected orders.
          {
            label: "Rejection notes",
            path: "/conversion/rejection-notes",
            icon: "doc",
          },
        ],
      },
      {
        title: "Investigate",
        items: [
          { label: "Transactions", path: "/transactions", icon: "receipt" },
          {
            label: "Missing conversions",
            path: "/missing-orders",
            icon: "search",
          },
        ],
      },
    ],
  },
  {
    key: "members",
    label: "Members",
    icon: "users",
    groups: [
      {
        title: "Members",
        items: [
          { label: "GoGoCash users", path: "/users", icon: "users" },
          {
            label: "MyCashBack users",
            path: "/users/mycashback",
            icon: "wallet",
          },
          {
            label: "MyCashBack contested",
            path: "/users/mycashback/contested",
            icon: "flag",
          },
        ],
      },
      {
        // The board also lists GoGoPass here; no sidebar page backs it yet.
        title: "Plans",
        items: [
          { label: "Membership", path: "/membership", icon: "star" },
          { label: "Subscription", path: "/subscription", icon: "refresh" },
          { label: "Credit score", path: "/credit-score", icon: "chart" },
        ],
      },
      {
        title: "Support",
        items: [
          { label: "Customer inbox", path: "/customer-inbox", icon: "inbox" },
        ],
      },
    ],
  },
  {
    key: "brands",
    label: "Brands and catalog",
    icon: "store",
    groups: [
      {
        title: "Brands",
        items: [
          { label: "Brands", path: "/brands", icon: "store" },
          { label: "Create brand", path: "/brands/create-brand", icon: "plus" },
          {
            label: "Commission",
            path: "/brands?tab=commission",
            icon: "receipt",
          },
          { label: "Policy", path: "/brands?tab=policy", icon: "doc" },
          {
            label: "User tracking links",
            path: "/brands?tab=deeplink",
            icon: "link",
          },
          { label: "Top brands", path: "/brands?tab=top-brands", icon: "star" },
          {
            label: "Landing rails",
            path: "/brands?tab=landing-rails",
            icon: "image",
          },
          {
            label: "Tracking liveness",
            path: "/brands/tracking-liveness",
            icon: "pulse",
          },
          // Added since the board (#3130): live programmes' promotion rules.
          {
            label: "Programme rules",
            path: "/brands/programme-rules",
            icon: "doc",
          },
        ],
      },
      {
        title: "Commerce",
        items: [
          { label: "Shops (Shopee / Lazada)", path: "/shops", icon: "store" },
          { label: "Catalog overview", path: "/catalog", icon: "chart" },
          // Added since the board; "Catalog" keeps it apart from Growth banners.
          { label: "Catalog banners", path: "/catalog/banners", icon: "image" },
          // Added since the board; "Catalog" keeps it apart from /shops above.
          { label: "Catalog shops", path: "/catalog/shops", icon: "store" },
          { label: "Products", path: "/catalog/products", icon: "tag" },
          { label: "Inventory", path: "/catalog/inventory", icon: "receipt" },
          { label: "Orders", path: "/catalog/orders", icon: "inbox" },
        ],
      },
      {
        title: "Discovery",
        items: [
          { label: "Search", path: "/search-config", icon: "search" },
          { label: "Category", path: "/category", icon: "tag" },
          { label: "Discover", path: "/discover", icon: "globe" },
        ],
      },
      {
        title: "Partners",
        items: [{ label: "Partner program", path: "/partners", icon: "link" }],
      },
    ],
  },
  {
    key: "growth",
    label: "Growth",
    icon: "megaphone",
    groups: [
      {
        title: "Banners",
        items: [
          { label: "Home page banner", path: "/banner", icon: "image" },
          {
            label: "Page banners",
            path: "/banner/all-brand-page",
            icon: "image",
          },
          { label: "Modal popups", path: "/banner/modal-popups", icon: "doc" },
          {
            label: "Popup status",
            path: "/banner/popup-history",
            icon: "pulse",
          },
          { label: "Flash sale", path: "/banner/flash-sale", icon: "clock" },
          {
            label: "Floating widget",
            path: "/banner/floating-widget",
            icon: "plus",
          },
        ],
      },
      {
        title: "Engagement",
        items: [
          { label: "Quest", path: "/quest", icon: "flag" },
          { label: "Create reward", path: "/reward", icon: "gift" },
          { label: "Create points", path: "/points", icon: "star" },
          { label: "Sponsors", path: "/sponsors", icon: "megaphone" },
          {
            label: "Campaigns and email",
            path: "/notifications",
            icon: "mail",
          },
        ],
      },
      {
        title: "Coupons",
        items: [
          { label: "Coupon history", path: "/coupon", icon: "ticket" },
          {
            label: "Withdraw fee coupons",
            path: "/coupon/withdraw-fee",
            icon: "ticket",
          },
        ],
      },
      {
        title: "Referral",
        items: [
          { label: "Referral", path: "/referral", icon: "users" },
          { label: "Invite funnel", path: "/invite-funnel", icon: "chart" },
          { label: "Invite claims", path: "/invite-claims", icon: "inbox" },
        ],
      },
    ],
  },
  {
    key: "settings",
    label: "Settings",
    icon: "sliders",
    groups: [
      {
        title: "Platform",
        items: [
          { label: "Markets", path: "/markets", icon: "globe" },
          { label: "Product access", path: "/product-access", icon: "key" },
          { label: "Social login", path: "/auth-providers", icon: "shield" },
          { label: "Fee structure", path: "/fee", icon: "receipt" },
          {
            label: "Referral program",
            path: "/referral-programme",
            icon: "gift",
          },
        ],
      },
      {
        title: "Access",
        items: [
          { label: "Admin users", path: "/admin-users", icon: "users" },
          { label: "Roles", path: "/roles", icon: "shield" },
        ],
      },
      {
        title: "Compliance",
        items: [{ label: "Legal", path: "/legal", icon: "doc" }],
      },
    ],
  },
];

/**
 * The sidebar entry that gates each path. A top-level link (path + its own
 * permission) is read as a sub-item with that permission, which is exactly how
 * `filterNav` treats it.
 */
const SIDEBAR_GATES: ReadonlyMap<string, NavSubItem> = new Map(
  navItems.flatMap((item): [string, NavSubItem][] => [
    ...(item.path
      ? [
          [
            item.path,
            { name: item.name, path: item.path, permission: item.permission },
          ] as [string, NavSubItem],
        ]
      : []),
    ...(item.subItems ?? []).map((sub): [string, NavSubItem] => [
      sub.path,
      sub,
    ]),
  ]),
);

/** The frame menu this admin may open, with the sidebar's own gates: role
 *  checks per item, then the NEXT_PUBLIC_ENABLE_* gates. A path the sidebar
 *  does not know stays hidden. Empty groups and sections are dropped. */
export function visibleFrameSections(
  can: (p: Permission) => boolean,
  apiRole?: string | null,
): FrameNavSection[] {
  return FRAME_SECTIONS.map((section) => ({
    ...section,
    groups: section.groups
      .map((group) => ({
        ...group,
        items: filterHiddenAdminItems(
          group.items.filter((item) => {
            const gate = SIDEBAR_GATES.get(item.path);
            return gate ? isNavSubItemVisible(gate, can, apiRole) : false;
          }),
        ),
      }))
      .filter((group) => group.items.length > 0),
  })).filter((section) => section.groups.length > 0);
}

export type FrameLocation = {
  section: FrameNavSection;
  group: FrameNavGroup;
  item: FrameNavItem;
};

/**
 * Where a URL sits in the menu, for the active item and the breadcrumb.
 * An item whose pathname equals `pathname` and whose query params are all in
 * `search` wins, the one with the most params first (`/brands?tab=commission`
 * is Commission, `/brands` is Brands). Otherwise the longest item pathname that
 * is a whole-segment prefix wins (`/users/123` is GoGoCash users); items with
 * query params never act as prefixes. `search` may carry its leading "?".
 */
export function resolveFrameLocation(
  sections: readonly FrameNavSection[],
  pathname: string,
  search: string,
): FrameLocation | null {
  const present = new URLSearchParams(search);
  const entries = sections.flatMap((section) =>
    section.groups.flatMap((group) =>
      group.items.map((item) => {
        const [itemPathname, query = ""] = item.path.split("?");
        return {
          location: { section, group, item },
          pathname: itemPathname,
          params: [...new URLSearchParams(query)],
        };
      }),
    ),
  );

  let best: (typeof entries)[number] | null = null;
  for (const entry of entries) {
    if (entry.pathname !== pathname) continue;
    if (!entry.params.every(([k, v]) => present.getAll(k).includes(v))) {
      continue;
    }
    if (!best || entry.params.length > best.params.length) best = entry;
  }
  if (best) return best.location;

  for (const entry of entries) {
    if (entry.params.length > 0) continue;
    if (!pathname.startsWith(`${entry.pathname}/`)) continue;
    if (!best || entry.pathname.length > best.pathname.length) best = entry;
  }
  return best ? best.location : null;
}

/**
 * The breadcrumb for a menu location: section, group, then the page. A group
 * named like its section shows once, as on the dashboard board ("Overview ›
 * Platform dashboard").
 */
export function frameBreadcrumbTrail(location: FrameLocation | null): string[] {
  if (!location) return [];
  const { section, group, item } = location;
  return group.title === section.label
    ? [section.label, item.label]
    : [section.label, group.title, item.label];
}
