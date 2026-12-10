import {
  isAdminDesignMixOn,
  type AdminDesignMixPiece,
} from "@/config/adminDesignMix";
import { filterHiddenAdminItems } from "@/config/featureFlags";
import {
  isNavSubItemVisible,
  navItems,
  type NavSubItem,
} from "@/layout/AppSidebarContent";
import { permissionForRoute, type Permission } from "@/lib/rbac";

import type { FrameIconName } from "./frameIcons";

/**
 * The admin frame's menu: eleven rail sections, each a list of groups. Sections,
 * groups, order, labels and icons follow the owner's menu drawing (canvas tab 9,
 * "Admin menu bar, every section", `MenuBars.dc.html`, 24 Oct 2026); the page
 * each item opens follows that drawing's map (`MenuPages.dc.html`). Every
 * sidebar page sits in exactly one item, and every item opens a page the app
 * has (frameNav.test.ts pins both). Cash flow and Quest home are drawn but not
 * built: their routes render nothing until their server is ready (owner, 25 Oct
 * 2026; blankPages.test.tsx pins them). Cash flow's line stays hidden until its
 * page is built, and Quest home's while its piece is off. Quest tasks (#4250) opens `/quest/tasks`
 * while its piece is on and is hidden while it is off (#5128). Winners and
 * Rank prizes open their redesigned pages while their pieces are on
 * (`PIECE_ROUTED_PATHS`): Winners opens `/quest/winners` (#4251), and Rank
 * prizes opens `/quest/rank-prizes` (#4252). While a piece is off, its line
 * keeps the classic path: Winners opens the quest list, which has a Winners
 * link per row, and Rank prizes opens the classic editor's rewards panel.
 * Each of those tickets changes only its own line (#4354). Test orders and
 * Shop orders watch sit under Conversions
 * To check (#3133); they shipped after the 24 Oct drawing, as Conversion
 * Management tabs. Unclaimed sits under Conversions To check after Held
 * conversions (#3108), matching the classic Conversion Management tab.
 * Inbox overview and Money overview lead their sections (the founder, 10 Dec
 * 2026: each big section opens on its own dashboard); both are hidden, and
 * their routes render nothing, while the section-overview piece is off.
 *
 * Permissions are not copied here: `visibleFrameSections` asks the sidebar's
 * own entry for each path, and the route guard for the pages the sidebar hides.
 */

export type FrameSectionKey =
  | "home"
  | "inbox"
  | "money"
  | "conversions"
  | "members"
  | "brands"
  | "partners"
  | "marketing"
  | "quest"
  | "store"
  | "settings";
export type FrameNavItem = { label: string; path: string; icon: FrameIconName };
/** A group the drawing leaves untitled (Home, Inbox, Store) has no title. */
export type FrameNavGroup = { title?: string; items: FrameNavItem[] };
export type FrameNavSection = {
  key: FrameSectionKey;
  label: string;
  icon: FrameIconName;
  groups: FrameNavGroup[];
};

export const FRAME_SECTIONS: readonly FrameNavSection[] = [
  {
    key: "home",
    label: "Home",
    icon: "home",
    groups: [
      {
        items: [
          { label: "Platform dashboard", path: "/dashboard", icon: "chart" },
          { label: "Executive overview", path: "/executive", icon: "grid" },
          { label: "Platform activity", path: "/activity", icon: "pulse" },
        ],
      },
    ],
  },
  {
    key: "inbox",
    label: "Inbox",
    icon: "inbox",
    groups: [
      {
        items: [
          // Each section's overview leads it (founder, 10 Dec 2026), behind
          // section-overview (PIECE_GATED_PATHS).
          { label: "Inbox overview", path: "/inbox", icon: "chart" },
          { label: "Customer inbox", path: "/customer-inbox", icon: "chat" },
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
        // Untitled, so the breadcrumb reads Money › Money overview.
        items: [{ label: "Money overview", path: "/money", icon: "chart" }],
      },
      {
        title: "Money out",
        items: [
          { label: "Withdraw requests", path: "/withdraw", icon: "wallet" },
          {
            label: "Referral payouts",
            path: "/referral-payouts",
            icon: "gift",
          },
          { label: "Give rewards", path: "/reward", icon: "coins" },
          {
            label: "MyCashback contested",
            path: "/users/mycashback/contested",
            icon: "warning",
          },
        ],
      },
      {
        title: "Records and fees",
        items: [
          {
            label: "Cash flow",
            path: "/transactions/cash-flow",
            icon: "cashFlow",
          },
          { label: "Transactions", path: "/transactions", icon: "receipt" },
          { label: "Fee structure", path: "/fee", icon: "receipt" },
        ],
      },
    ],
  },
  {
    key: "conversions",
    label: "Conversions",
    icon: "refresh",
    groups: [
      {
        title: "To check",
        items: [
          {
            label: "Held conversions",
            path: "/conversion/held",
            icon: "clock",
          },
          {
            label: "Unclaimed",
            path: "/conversion/unclaimed",
            icon: "users",
          },
          {
            label: "Missing conversions",
            path: "/missing-orders",
            icon: "warning",
          },
          {
            label: "Untagged orders",
            path: "/conversion/untagged",
            icon: "untagged",
          },
          {
            label: "Rejection notes",
            path: "/conversion/rejection-notes",
            icon: "doc",
          },
          {
            label: "Test orders",
            path: "/conversion/test-orders",
            icon: "check",
          },
          {
            label: "Shop orders watch",
            path: "/conversion/shop-orders-watch",
            icon: "chart",
          },
        ],
      },
      {
        title: "All conversions",
        items: [
          { label: "Conversion lists", path: "/conversion", icon: "grid" },
          {
            label: "Created conversions",
            path: "/conversion?tab=created",
            icon: "plus",
          },
          {
            label: "Refresh from partner",
            path: "/conversion/refresh",
            icon: "refresh",
          },
          {
            label: "Find linked records",
            path: "/ops-search",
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
        title: "Accounts",
        items: [
          { label: "GoGoCash users", path: "/users", icon: "user" },
          {
            // Founder, 10 Dec 2026: members waiting for their account deletion.
            label: "Deletion requests",
            path: "/users/deletion-requests",
            icon: "clock",
          },
          {
            label: "MyCashback users",
            path: "/users/mycashback",
            icon: "users",
          },
          { label: "Credit score", path: "/credit-score", icon: "chart" },
        ],
      },
      {
        title: "Plans",
        items: [
          { label: "Membership", path: "/membership", icon: "membership" },
          { label: "Subscription", path: "/subscription", icon: "refresh" },
          { label: "GoGoPass", path: "/gogopass", icon: "gogopass" },
        ],
      },
      {
        title: "Access",
        items: [
          { label: "Product access", path: "/product-access", icon: "lock" },
        ],
      },
    ],
  },
  {
    key: "brands",
    label: "Brands",
    icon: "store",
    groups: [
      {
        title: "Brands",
        items: [
          { label: "Brands", path: "/brands", icon: "store" },
          { label: "Create brand", path: "/brands/create-brand", icon: "plus" },
          {
            label: "Group links into a brand",
            path: "/brands/grouping",
            icon: "link",
          },
          {
            label: "No-offer brands",
            path: "/brands/parents",
            icon: "warning",
          },
        ],
      },
      {
        title: "Shop pages",
        items: [
          { label: "Top brands", path: "/brands?tab=top-brands", icon: "star" },
          {
            label: "Landing rails",
            path: "/brands?tab=landing-rails",
            icon: "layers",
          },
          { label: "Category", path: "/category", icon: "grid" },
          { label: "Discover", path: "/discover", icon: "globe" },
          { label: "Search", path: "/search-config", icon: "search" },
        ],
      },
    ],
  },
  {
    key: "partners",
    label: "Partners",
    icon: "link",
    groups: [
      {
        title: "Programs",
        items: [
          {
            label: "Commission",
            path: "/brands?tab=commission",
            icon: "coins",
          },
          {
            label: "Program rules",
            path: "/brands/programme-rules",
            icon: "doc",
          },
          {
            label: "Terms by category",
            path: "/brands?tab=policy",
            icon: "doc",
          },
          { label: "Marketplace shops", path: "/shops", icon: "shop" },
        ],
      },
      {
        title: "Tracking",
        items: [
          {
            label: "User tracking links",
            path: "/brands?tab=deeplink",
            icon: "link",
          },
          {
            label: "Stuck tracking links",
            path: "/stuck-reservations",
            icon: "clock",
          },
          {
            label: "Tracking liveness",
            path: "/brands/tracking-liveness",
            icon: "trackingLiveness",
          },
          {
            label: "Bulk attach Impact links",
            path: "/brands/bulk-attach-tracking",
            icon: "layers",
          },
        ],
      },
    ],
  },
  {
    key: "marketing",
    label: "Marketing",
    icon: "megaphone",
    groups: [
      {
        title: "Referral",
        items: [
          { label: "Referral program", path: "/referral", icon: "gift" },
          {
            label: "Referral offer",
            path: "/referral-programme",
            icon: "referral",
          },
          { label: "Invite funnel", path: "/invite-funnel", icon: "chart" },
          { label: "Invite claims", path: "/invite-claims", icon: "tray" },
        ],
      },
      {
        title: "Offers and messages",
        items: [
          { label: "Coupons", path: "/coupon", icon: "ticket" },
          {
            label: "Withdraw fee coupons",
            path: "/coupon/withdraw-fee",
            icon: "ticket",
          },
          {
            label: "Campaigns and email",
            path: "/notifications",
            icon: "email",
          },
          {
            label: "Flash sale",
            path: "/banner/flash-sale",
            icon: "flashSale",
          },
        ],
      },
      {
        title: "Banners and pop-ups",
        items: [
          { label: "Home page banner", path: "/banner", icon: "image" },
          {
            label: "Page banners",
            path: "/banner/all-brand-page",
            icon: "image",
          },
          {
            label: "Modal pop-ups",
            path: "/banner/modal-popups",
            icon: "popups",
          },
          {
            label: "Pop-up status",
            path: "/banner/popup-history",
            icon: "pulse",
          },
          {
            label: "Floating widget",
            path: "/banner/floating-widget",
            icon: "star",
          },
        ],
      },
    ],
  },
  {
    key: "quest",
    label: "Quest",
    icon: "trophy",
    groups: [
      {
        title: "Quests",
        items: [
          { label: "Quest home", path: "/quest/home", icon: "trophy" },
          { label: "Quest list", path: "/quest", icon: "grid" },
          { label: "Create quest", path: "/quest/create", icon: "plus" },
          { label: "Quest tasks", path: "/quest/tasks", icon: "flag" },
        ],
      },
      {
        title: "Results",
        items: [
          { label: "Winners", path: "/quest?panel=winners", icon: "crown" },
          { label: "Rank prizes", path: "/quest?panel=rewards", icon: "gift" },
          { label: "Give points", path: "/points", icon: "coins" },
        ],
      },
      {
        title: "Partners",
        items: [{ label: "Sponsors", path: "/sponsors", icon: "users" }],
      },
    ],
  },
  {
    key: "store",
    label: "Store",
    icon: "cart",
    groups: [
      {
        items: [
          { label: "Store overview", path: "/catalog", icon: "chart" },
          { label: "Store banners", path: "/catalog/banners", icon: "image" },
          { label: "Shops", path: "/catalog/shops", icon: "shop" },
          { label: "Products", path: "/catalog/products", icon: "box" },
          { label: "Inventory", path: "/catalog/inventory", icon: "inventory" },
          { label: "Orders", path: "/catalog/orders", icon: "receipt" },
        ],
      },
    ],
  },
  {
    key: "settings",
    label: "Settings",
    icon: "settings",
    groups: [
      {
        title: "Platform",
        items: [
          { label: "Markets", path: "/markets", icon: "globe" },
          { label: "Sign-in options", path: "/auth-providers", icon: "signIn" },
          { label: "Legal", path: "/legal", icon: "doc" },
          { label: "Feature status", path: "/feature-status", icon: "flag" },
          { label: "Partner apps", path: "/partners", icon: "link" },
        ],
      },
      {
        title: "Access",
        items: [
          { label: "Admin users", path: "/admin-users", icon: "user" },
          { label: "Roles", path: "/roles", icon: "shield" },
        ],
      },
      {
        title: "Alerts and help",
        items: [
          {
            label: "Alert routing",
            path: "/notifications?tab=ops",
            icon: "bellAlert",
          },
          {
            label: "Transactional emails",
            path: "/notifications?tab=catalog",
            icon: "email",
          },
          { label: "Admin guide", path: "/support", icon: "doc" },
        ],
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

/**
 * The gate for one menu path: the sidebar's own entry when it lists the page,
 * otherwise the permission the route guard asks before the page opens (the
 * pages the sidebar hides, such as /executive, and the Notifications tabs).
 */
function frameGate(path: string): NavSubItem {
  const sidebar = SIDEBAR_GATES.get(path);
  if (sidebar) return sidebar;
  const permission = permissionForRoute(path.split("?")[0]);
  return { name: path, path, ...(permission ? { permission } : {}) };
}

/**
 * Lines whose page is built behind its own piece. The route renders nothing
 * while the piece is off, so the line is hidden until it is on (#5128).
 */
const PIECE_GATED_PATHS: Readonly<
  Record<string, "quest-tasks" | "quest-home" | "section-overview">
> = {
  "/quest/tasks": "quest-tasks",
  "/quest/home": "quest-home",
  "/inbox": "section-overview",
  "/money": "section-overview",
};

/**
 * Lines whose route renders nothing whatever the mix: the page is drawn but not
 * built (Cash flow waits on #4198 and #5360). Hidden until the route renders a
 * page; then move the line to PIECE_GATED_PATHS.
 */
const UNBUILT_PATHS: ReadonlySet<string> = new Set(["/transactions/cash-flow"]);

function pieceIsOn(item: FrameNavItem): boolean {
  if (UNBUILT_PATHS.has(item.path)) return false;
  const piece = PIECE_GATED_PATHS[item.path];
  return !piece || isAdminDesignMixOn(piece);
}

/**
 * Lines that open their redesigned page while its piece is on and keep the
 * classic path while it is off: Winners (#4251) opens `/quest/winners`, and
 * Rank prizes (#4252) opens `/quest/rank-prizes`. The gates above read the
 * classic path.
 */
const PIECE_ROUTED_PATHS: Readonly<
  Record<string, { piece: AdminDesignMixPiece; path: string }>
> = {
  "/quest?panel=winners": { piece: "quest-winners", path: "/quest/winners" },
  "/quest?panel=rewards": { piece: "rank-prizes", path: "/quest/rank-prizes" },
};

function pieceRoute(item: FrameNavItem): FrameNavItem {
  const routed = PIECE_ROUTED_PATHS[item.path];
  return routed && isAdminDesignMixOn(routed.piece)
    ? { ...item, path: routed.path }
    : item;
}

/**
 * The whole menu with each routed line listed at both of its paths, the
 * classic one and the redesigned one, whatever its piece. For naming a page
 * from an address that may be either (Access denied names `/quest/rank-prizes`
 * "Rank prizes", not the quest list its prefix matches); never for drawing a
 * menu.
 */
export function frameSectionsByAnyPath(): FrameNavSection[] {
  return FRAME_SECTIONS.map((section) => ({
    ...section,
    groups: section.groups.map((group) => ({
      ...group,
      items: group.items.flatMap((item) => {
        const routed = PIECE_ROUTED_PATHS[item.path];
        return routed ? [item, { ...item, path: routed.path }] : [item];
      }),
    })),
  }));
}

/** The frame menu this admin may open, with the sidebar's own gates: role
 *  checks per item, then the NEXT_PUBLIC_ENABLE_* gates. Empty groups and
 *  sections are dropped. */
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
          group.items.filter((item) =>
            isNavSubItemVisible(frameGate(item.path), can, apiRole),
          ),
        )
          .filter(pieceIsOn)
          .map(pieceRoute),
      }))
      .filter((group) => group.items.length > 0),
  })).filter((section) => section.groups.length > 0);
}

/**
 * The phone dock's own sections (#5707): the classic phone dock's daily four
 * (Dashboard, Users, Brands, Withdraw) as their frame sections.
 */
const DOCK_PREFERRED: ReadonlySet<FrameSectionKey> = new Set([
  "home",
  "money",
  "members",
  "brands",
]);
const DOCK_SLOTS = 4;

/**
 * Which of the admin's sections sit on the phone dock and which go under More
 * (#5707). The dock holds four, in rail order; a preferred section the admin
 * cannot open gives its slot to the next section in rail order. With five
 * sections or fewer all of them fit, since More would take the fifth slot to
 * hold one.
 */
export function dockSections(sections: readonly FrameNavSection[]): {
  primary: FrameNavSection[];
  more: FrameNavSection[];
} {
  if (sections.length <= DOCK_SLOTS + 1) {
    return { primary: [...sections], more: [] };
  }
  const ranked = [
    ...sections.filter((s) => DOCK_PREFERRED.has(s.key)),
    ...sections.filter((s) => !DOCK_PREFERRED.has(s.key)),
  ];
  const onDock = new Set(ranked.slice(0, DOCK_SLOTS).map((s) => s.key));
  return {
    primary: sections.filter((s) => onDock.has(s.key)),
    more: sections.filter((s) => !onDock.has(s.key)),
  };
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
 * One breadcrumb: its words, and the page it opens when it has one. `current`
 * says whether it is the page you are on; left out, the last crumb is.
 */
export type FrameCrumb = { label: string; href?: string; current?: boolean };

/**
 * The breadcrumb for a menu location: section, group, then the page. An
 * untitled group, or one named like its section, adds no crumb of its own
 * ("Home › Platform dashboard", "Brands › Create brand").
 *
 * Each crumb names the page it opens, so the trail is a way back up the menu
 * (founder, 10 Dec 2026): the section and the group open their first page, as
 * the menu in `location` lists it, and the page opens itself. Resolve the
 * location from `visibleFrameSections`, so a crumb only opens a page the
 * admin's own menu shows.
 */
export function frameBreadcrumbCrumbs(
  location: FrameLocation | null,
): FrameCrumb[] {
  if (!location) return [];
  const { section, group, item } = location;
  const crumbs: FrameCrumb[] = [
    { label: section.label, href: section.groups[0]?.items[0]?.path },
    ...(group.title
      ? [{ label: group.title, href: group.items[0]?.path }]
      : []),
    { label: item.label, href: item.path },
  ];
  // A crumb that only repeats the one before it adds nothing: Brands › Brands,
  // Quest › Quests › Quest list (#5705 P2-13). The crumb kept opens its own
  // page: Quest opens the section's first page.
  const kept: FrameCrumb[] = [];
  for (const crumb of crumbs) {
    const before = kept[kept.length - 1];
    if (!before || !repeats(before.label, crumb.label)) kept.push(crumb);
  }
  return kept;
}

/** The breadcrumb's words alone: `frameBreadcrumbCrumbs` without the pages. */
export function frameBreadcrumbTrail(location: FrameLocation | null): string[] {
  return frameBreadcrumbCrumbs(location).map((crumb) => crumb.label);
}

/** The same word, ignoring case and a plural s. */
function repeats(crumb: string, next: string): boolean {
  const stem = (text: string) => text.toLowerCase().replace(/s$/, "");
  return stem(crumb) === stem(next);
}

/**
 * Where the menu keeps a page: its section, then its group unless the group
 * only repeats the section, by the breadcrumb's rule (Quest › Quests is
 * Quest). The page's own label is left out, so a page that shares its
 * section's word, such as Brands, still has a place in the command palette
 * (#5796).
 */
export function frameMenuPlace(
  section: FrameNavSection,
  group: FrameNavGroup,
): string[] {
  return group.title && !repeats(section.label, group.title)
    ? [section.label, group.title]
    : [section.label];
}

/**
 * The menu's own word for a page: the label of the item that opens `path`.
 * The headings, the breadcrumb and the menu all read it, so a label has one
 * spelling (#5705 P2-12). It throws for a path no item opens, so a typo in a
 * page fails its test instead of drawing a made-up heading.
 */
export function frameLabel(path: string): string {
  for (const section of FRAME_SECTIONS) {
    for (const group of section.groups) {
      for (const item of group.items) {
        if (item.path === path) return item.label;
      }
    }
  }
  throw new Error(`frameLabel: no menu item opens ${path}`);
}

/**
 * The two pages the profile menu opens. They sit outside the menu (pages 82
 * and 83, #4354), so the rail shows no section, but the bar's breadcrumb still
 * says where you are (#5705 P2-13).
 */
export const ACCOUNT_PAGES = {
  "/profile": "Profile",
  "/account-settings": "Account settings",
} as const;

export function accountPageTrail(pathname: string): string[] | null {
  const label = (ACCOUNT_PAGES as Readonly<Record<string, string>>)[pathname];
  return label ? ["Account", label] : null;
}

/** Pages whose `?view=` opens a sub-page the board names in the breadcrumb. */
const SUB_PAGE_CRUMBS: Readonly<Record<string, Record<string, string>>> = {
  "/withdraw": { pending: "Pending", transferred: "Transferred" },
};

/**
 * The last crumb a sub-page adds after its page, as the Withdraw board draws
 * "… › Withdraw requests › Pending"; null on the page itself.
 */
export function frameSubPageCrumb(
  pathname: string,
  search: string,
): string | null {
  const view = new URLSearchParams(search).get("view") ?? "";
  return SUB_PAGE_CRUMBS[pathname]?.[view] ?? null;
}

/**
 * The page area under the top bar. Each board draws its own space around the
 * page: the dashboard board 24px above and 48px under, the Withdraw board 24px
 * and 40px, a member page (`/withdraw/[id]`, the MemberC board) 20px above and
 * 48px under. A page without its own board keeps the dashboard's. The area has
 * no width cap (#5707): the page's own `PageContainer` decides, `wide` using
 * the whole panel and `reading` stopping at 1040px.
 *
 * The side panel docks over the right 440px of the main panel. From a 1760px
 * window (a main panel about 1440px wide) an open docked panel keeps that
 * strip clear: the shell's right padding grows to the panel's width plus the
 * usual 24px, so the list's last column and row actions stay visible
 * (#5707 review round 1, L1). Narrower, the panel covers the list's right
 * edge as before.
 *
 * Each area also publishes the room under it at the page's end,
 * `--admin-content-foot`: its own bottom padding, plus the 8px margin and
 * 1px border of the frame's card (`main` in AdminFrame). A DataTable takes it
 * off its scroll region's height bound, so a list that ends the page keeps
 * its sticky header under the top bar with the page scrolled to its end
 * (#5707 review round 2, M1). Literal classes, so Tailwind finds them.
 */
// design-ok: 464px is the side panel's 440px (`panel-width`, DetailPanel's
// w-[440px]) plus the shell's own 24px padding.
const CONTENT_SHELL =
  "w-full min-w-0 px-4 sm:px-6 min-[1760px]:group-has-[[data-panel-layer]_[data-detail-panel]]/panel-layer:pr-[464px]";
const PAGE_AREAS: Readonly<Record<string, string>> = {
  "/withdraw": "pt-6 pb-10 [--admin-content-foot:calc(2.5rem+0.5rem+1px)]",
};
const MEMBER_PAGE = /^\/withdraw\/[^/]+$/;
const MEMBER_AREA = "pt-5 pb-12 [--admin-content-foot:calc(3rem+0.5rem+1px)]";
const BOARD_AREA = "pt-6 pb-12 [--admin-content-foot:calc(3rem+0.5rem+1px)]";

export function frameContentShell(pathname: string): string {
  const area =
    PAGE_AREAS[pathname] ??
    (MEMBER_PAGE.test(pathname) ? MEMBER_AREA : BOARD_AREA);
  return `${CONTENT_SHELL} ${area}`;
}
