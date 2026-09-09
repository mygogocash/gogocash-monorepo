/** Tools that must never be registered, even if a caller asks for them. */
export const DENIED_ADMIN_MCP_TOOLS = [
  "update_fee_rate",
  "approve_withdraw",
  "reject_withdraw",
  "add_conversion",
  "update_user_wallet",
  "invite_admin",
  "change_admin_role",
  "close_market",
  "activate_cashback",
] as const;

export const ALLOWED_WRITE_TOOLS = [
  "update_offer_tracking",
  "set_offer_country",
  "approve_offer",
  "reject_offer",
  "save_top_brands",
] as const;

export type DeniedAdminMcpTool = (typeof DENIED_ADMIN_MCP_TOOLS)[number];
export type AllowedWriteTool = (typeof ALLOWED_WRITE_TOOLS)[number];

export function isDeniedAdminMcpTool(name: string): boolean {
  return (DENIED_ADMIN_MCP_TOOLS as readonly string[]).includes(name);
}

export function assertToolAllowed(name: string): void {
  if (isDeniedAdminMcpTool(name)) {
    throw new Error(`Admin MCP refuses to register ${name}.`);
  }
}
