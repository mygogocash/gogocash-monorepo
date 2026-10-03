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
  // Solana USDC rail admin actions (contract v0 §7.3): who may withdraw USDC,
  // and the wallet a member is pinned or bound to. Audited superadmin routes
  // only (withdraw.solana_allowlist_added / withdraw.solana_allowlist_removed).
  "add_solana_allowlist_entry",
  "remove_solana_allowlist_entry",
  // Solana USDC rail row and rail actions (contract v0 §7.3, #2991): reverify
  // can mark a payout paid, retry re-queues one for sending, resume clears the
  // halt latch. Audited approver routes only (withdraw.solana_reverified /
  // withdraw.solana_retried / withdraw.solana_rail_resumed).
  "reverify_solana_withdrawal",
  "retry_solana_withdrawal",
  "resume_solana_rail",
] as const;

export const ALLOWED_WRITE_TOOLS = [
  "update_offer_tracking",
  "set_offer_country",
  "approve_offer",
  "reject_offer",
  "save_top_brands",
] as const;

export function isDeniedAdminMcpTool(name: string): boolean {
  return (DENIED_ADMIN_MCP_TOOLS as readonly string[]).includes(name);
}

export function assertToolAllowed(name: string): void {
  if (isDeniedAdminMcpTool(name)) {
    throw new Error(`Admin MCP refuses to register ${name}.`);
  }
}
