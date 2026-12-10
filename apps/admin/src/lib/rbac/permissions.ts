/**
 * RBAC permission matrix + checks. Permissions are `${resource}:${action}`
 * strings; roles map to the permissions they hold. Pure and unit-tested so the
 * same logic backs UI gating, route middleware, and API enforcement.
 */
import { isAdminDesignMixOn } from "@/config/adminDesignMix";

import { asRole, fromApiRole, isRole, type Role } from "./roles";

export const RESOURCES = [
  "dashboard",
  "activity",
  "users",
  "adminUsers",
  "brands",
  "withdraw",
  "fee",
  "conversion",
  "banner",
  "catalog",
  "inventory",
  "orders",
  "payments",
  "coupon",
  "quest",
  // Partner Program (issue #1060). `partner:credentials` is high-risk and
  // gated separately from `partner:manage`: a partner-manage caller can
  // shape actions/config; only a `partner:credentials` caller can mint or
  // revoke the shared secrets used at ingest-time.
  "partner",
  // GoGoQuest Sponsor MVP-E (#2464). Ops console for accounts/campaigns/
  // missions/links/events/invoices — not MiniPay partner_apps.
  "sponsor",
  "legal",
  "inbox",
  // Push notification campaigns. `notification:manage` is the write half of the
  // one surface that can notify every member at once, so it is granted like
  // `banner:manage` (content roles and up), and the send itself is a separate
  // explicitly-confirmed request rather than part of a save.
  "notification",
] as const;
export type Resource = (typeof RESOURCES)[number];
export type Action = "view" | "manage";
export type Permission =
  | `${Resource}:${Action}`
  | "withdraw:approve"
  | "payments:refund"
  | "partner:credentials"
  | "legal:publish"
  // Second-admin sign-off on every campaign before it can send, and Send back
  // with a note (D5, #4232; API `POST /admin/notification-campaigns/:id/approve`
  // and `/send-back`). Held by admin and super_admin only; editors can compose
  // (`notification:manage`) but never approve their own campaigns.
  | "notification:approve";

// sponsor:view is support+ (editor) — not viewer. Matches API @Roles('support').
const allView = RESOURCES.filter((r) => r !== "legal" && r !== "sponsor").map(
  (r) => `${r}:view` as Permission,
);
const allManage = RESOURCES.map((r) => `${r}:manage` as Permission);

/** Every assignable permission — used by the Role Management permission picker. */
export const ALL_PERMISSIONS: Permission[] = [
  ...RESOURCES.flatMap((r) => [`${r}:view`, `${r}:manage`] as Permission[]),
  "withdraw:approve",
  "payments:refund",
  "partner:credentials",
  "legal:publish",
  "notification:approve",
];

/**
 * `withdraw:approve` is the Accountant's alone (#3113, founder decision Q1,
 * 2026-10-03). Super Admin and Admin keep approving by API rank until the API
 * runs with WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1; then only holders can.
 */
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  super_admin: [
    ...allView,
    ...allManage,
    "sponsor:view",
    "payments:refund",
    "partner:credentials",
    "legal:view",
    "legal:publish",
    "notification:approve",
  ],
  // Full operational access, but cannot manage other admins / their roles.
  admin: [
    ...allView,
    ...allManage.filter((p) => p !== "adminUsers:manage"),
    "sponsor:view",
    "payments:refund",
    "partner:credentials",
    "legal:view",
    "notification:approve",
  ],
  // Approves withdrawals and money grants; read-only everywhere else.
  accountant: [...allView, "withdraw:manage", "withdraw:approve"],
  // Content operations only; read everything else.
  editor: [
    ...allView,
    "sponsor:view",
    "brands:manage",
    "banner:manage",
    "coupon:manage",
    "quest:manage",
    "conversion:manage",
    "legal:view",
    "legal:manage",
    "inbox:manage",
    "notification:manage",
  ],
  viewer: [...allView],
};

/**
 * The permission that opens /markets and /markets/<code> (#4263).
 *
 * The classic page draws its switches and editors for anyone who opens it, so
 * while it is the page (the `markets` piece off, which is the default) it
 * stays Super Admin only. The redesigned page (piece on) hides every switch,
 * Add a country and the four classic editors from anyone but a Super Admin,
 * and the server refuses their writes (`@Roles('superadmin')`) while it gives
 * the reads to every admin (`@Roles('viewer')`). So with the piece on, every
 * built-in role may open it read only: `dashboard:view` is the read every
 * built-in role holds (the /executive note below uses it the same way), and a
 * custom role still needs it. The flag is inlined at build time, so the edge
 * proxy, the route guard and the menu all read the same answer.
 */
export function marketsRoutePermission(): Permission {
  return isAdminDesignMixOn("markets") ? "dashboard:view" : "adminUsers:manage";
}

/** Pathname prefix → permission required to view that route. */
const ROUTE_VIEW_PERMISSION: {
  prefix: string;
  /** A function when the answer depends on a build-time switch. */
  permission: Permission | (() => Permission);
}[] = [
  { prefix: "/admin-users", permission: "adminUsers:view" },
  { prefix: "/roles", permission: "adminUsers:manage" },
  // Superadmin-only on the API (`@Roles('superadmin')` in
  // stuck-reservation-admin.controller.ts). `adminUsers:manage` is the only
  // permission held exclusively by the super_admin role, so it's reused here
  // rather than a permission `admin` also holds (e.g. `brands:view`).
  { prefix: "/stuck-reservations", permission: "adminUsers:manage" },
  // Superadmin-only on the API (`@Roles('superadmin')` in
  // admin-auth-provider-availability.controller.ts), for the same reason as
  // above: `adminUsers:manage` is the only permission exclusive to super_admin.
  // The blast radius justifies it — an illegal iOS combination here is the state
  // App Review rejected on 2026-08-13, and for a live listing Apple can pull the
  // app rather than reject an update.
  { prefix: "/auth-providers", permission: "adminUsers:manage" },
  // Superadmin-only on the API PATCH (`@Roles('superadmin')`). Same permission
  // reuse as Social Login: `adminUsers:manage` is exclusive to super_admin.
  { prefix: "/market-availability", permission: "adminUsers:manage" },
  { prefix: "/app-menu", permission: "adminUsers:manage" },
  // Cockpit at /markets and /markets/VN. Missing this prefix is ungated
  // (permissionForRoute returns null → proxy lets every signed-in role in).
  // `/markets` does not swallow `/market-availability` (no `/markets/` prefix
  // match). Keep the two old prefixes in v1 so the redirect pages stay gated.
  // Read only for every role once the redesigned page is on (#4263); see
  // `marketsRoutePermission`.
  { prefix: "/markets", permission: marketsRoutePermission },
  { prefix: "/product-access", permission: "adminUsers:manage" },
  { prefix: "/customer-inbox", permission: "inbox:view" },
  // The section overviews (founder, 10 Dec 2026) ask the permission of the
  // page whose numbers they show: the Inbox counts, the Withdraw totals.
  { prefix: "/inbox", permission: "inbox:view" },
  { prefix: "/money", permission: "withdraw:view" },
  { prefix: "/users", permission: "users:view" },
  { prefix: "/membership", permission: "users:view" },
  { prefix: "/subscription", permission: "users:view" },
  { prefix: "/credit-score", permission: "users:view" },
  { prefix: "/referral", permission: "users:view" },
  // #5537 (founder decision, 4 Nov 2026, batch 4 item 11): the four referral
  // pages open on users:view, as /referral does. `/referral` does not reach
  // them: a prefix matches itself and the pages under it, never
  // `/referral-payouts`. The menus ask the same (routePermissions.guard.test.ts).
  { prefix: "/referral-payouts", permission: "users:view" },
  { prefix: "/referral-programme", permission: "users:view" },
  { prefix: "/invite-funnel", permission: "users:view" },
  { prefix: "/invite-claims", permission: "users:view" },
  { prefix: "/brands", permission: "brands:view" },
  // #2835: shops inside Shopee / Lazada, listed under Brands Management.
  { prefix: "/shops", permission: "brands:view" },
  { prefix: "/missing-orders", permission: "brands:view" },
  { prefix: "/search-config", permission: "brands:view" },
  { prefix: "/category", permission: "brands:view" },
  { prefix: "/discover", permission: "brands:view" },
  { prefix: "/gogopass", permission: "users:view" },
  // #1869: narrowed to super_admin when this page was serving invented KPIs.
  // It now reads real aggregates from GET /admin/dashboard/insights, so the
  // original hazard is gone and the tightening is no longer load-bearing — it is
  // kept only because loosening a gate is a decision the founder makes, not a
  // side effect of wiring up data. `adminUsers:manage` is the sole permission
  // exclusive to super_admin, which is why it is reused here as in the two
  // entries above. To reopen the page to every admin, change this line back to
  // `dashboard:view` and update permissions.test.ts and permissionCatalog.ts
  // (both name /executive) in the same commit.
  { prefix: "/executive", permission: "adminUsers:manage" },
  { prefix: "/withdraw", permission: "withdraw:view" },
  { prefix: "/fee", permission: "fee:view" },
  { prefix: "/conversion", permission: "conversion:view" },
  // #3132 linked search results. The page opens on conversion:view; the API
  // also needs users:view, withdraw:view and brands:view (a custom role
  // without them sees the API's permission message, never the records).
  { prefix: "/ops-search", permission: "conversion:view" },
  { prefix: "/transactions", permission: "conversion:view" },
  { prefix: "/banner", permission: "banner:view" },
  { prefix: "/catalog/orders", permission: "orders:view" },
  { prefix: "/catalog/inventory", permission: "inventory:view" },
  { prefix: "/catalog/products", permission: "catalog:view" },
  { prefix: "/catalog/shops", permission: "catalog:view" },
  { prefix: "/catalog/banners", permission: "catalog:view" },
  { prefix: "/catalog", permission: "catalog:view" },
  { prefix: "/coupon", permission: "coupon:view" },
  { prefix: "/quest", permission: "quest:view" },
  { prefix: "/notifications", permission: "notification:view" },
  { prefix: "/reward", permission: "quest:view" },
  { prefix: "/points", permission: "quest:view" },
  { prefix: "/dashboard", permission: "dashboard:view" },
  { prefix: "/activity", permission: "activity:view" },
  { prefix: "/partners", permission: "partner:view" },
  { prefix: "/sponsors", permission: "sponsor:view" },
  { prefix: "/legal", permission: "legal:view" },
];

export function can(
  role: Role | null | undefined,
  permission: Permission,
): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function canAny(
  role: Role | null | undefined,
  permissions: Permission[],
): boolean {
  return permissions.some((p) => can(role, p));
}

/**
 * Client permission check against an optional dynamic role payload
 * (GET /admin/roles). Built-in tiers never lose static-matrix grants when the
 * API list lags (e.g. missing catalog:*); custom roles stay exact to the API.
 */
export function canWithDynamicPermissions(
  roleId: string | null | undefined,
  permission: Permission,
  dynamicPerms?: readonly string[] | null,
): boolean {
  if (!roleId) return false;
  if (!dynamicPerms) {
    return can(asRole(roleId), permission);
  }
  if (dynamicPerms.includes(permission)) return true;
  const mapped = fromApiRole(roleId);
  return isRole(mapped) && ROLE_PERMISSIONS[mapped].includes(permission);
}

/** The permission needed to view a route, or null if the route isn't gated. */
export function permissionForRoute(pathname: string): Permission | null {
  const match = ROUTE_VIEW_PERMISSION.find(
    (r) => pathname === r.prefix || pathname.startsWith(`${r.prefix}/`),
  );
  if (!match) return null;
  return typeof match.permission === "function"
    ? match.permission()
    : match.permission;
}
