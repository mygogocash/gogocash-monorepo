import { meetsApiRoleFloor, type ApiRoleFloor } from "@/lib/rbac/roles";

/**
 * The API `@Roles(...)` floor of the route behind each WebMCP read tool
 * (#5706). `toolRoleFloors.test.ts` reads the API sources and pins every row,
 * so a floor raised on the API fails the admin tests until it is raised here.
 *
 * Kept free of `@gogocash/admin-mcp` so the panel can filter by role without
 * loading the tool catalog; the registration chunk loads only when a tool is
 * left to offer. A tool missing from this table is never offered.
 */
export const WEBMCP_TOOL_ROLE_FLOORS: Readonly<Record<string, ApiRoleFloor>> =
  Object.freeze({
    admin_whoami: "viewer",
    list_offers: "viewer",
    get_offer: "viewer",
    search_users: "viewer",
    list_conversions: "viewer",
    list_withdrawals: "viewer",
    list_missing_orders: "viewer",
    list_banners: "viewer",
    list_quests: "viewer",
    list_markets: "viewer",
    get_fee_rate: "viewer",
    list_activity: "viewer",
    // #5708 S18 slice 1: GET /admin/dashboard/numbers.
    get_dashboard_numbers: "viewer",
    // #5708 S18 slice 2: GET /admin/withdrawals/:id.
    get_withdrawal_detail: "viewer",
    // #5708 S18 slice 3: GET /admin/members/:id/summary.
    get_member_summary: "viewer",
  });

/**
 * The WebMCP tools the API would let `apiRole` call: a built-in role on rank,
 * a missing role as a viewer. A custom role gets none, because no backing
 * route declares a `@RequirePermission(...)` it could pass on instead.
 */
export function webMcpToolsForRole(
  apiRole: unknown,
  floors: Readonly<Record<string, ApiRoleFloor>> = WEBMCP_TOOL_ROLE_FLOORS,
): string[] {
  return Object.keys(floors).filter((name) =>
    meetsApiRoleFloor(apiRole, floors[name]),
  );
}
