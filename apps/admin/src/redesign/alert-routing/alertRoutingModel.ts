/**
 * Display helpers for Alert routing (tab 78, #4270).
 *
 * Titles mirror `OPS_ALERT_EVENT_CATALOG` labels in the API, with the trailing
 * " (ops)" dropped for the board wording. Unknown keys fall back to a
 * sentence-case reading of the key so a new alert still shows something.
 */

/** Board-facing title for a known ops alert key. */
const ALERT_TITLES: Readonly<Record<string, string>> = {
  "ops.daily.report": "Daily ops report",
  "ops.withdrawal.requested": "Withdrawal requested",
  "ops.withdrawal.paid": "Withdrawal paid",
  "ops.withdrawal.sla_due": "Withdrawal close to 3 Thai bank working days",
  "ops.withdrawal.payout_details_expired":
    "Withdrawals ended without payout details",
  "ops.withdrawal.payout_details_notice_undelivered":
    "Payout-details deadline notice not delivered",
  "ops.withdrawal.payout_details_expiry_blocked": "Withdrawal expiry blocked",
  "ops.withdrawal.sla_overdue": "Withdrawal past 3 Thai bank working days",
  "ops.offers.pending_review_batch": "Offers awaiting review",
  "ops.affiliate.stuck_mint_reservations": "Brand shopping flow blocked",
  "ops.affiliate.tracking_hop_hidden_batch":
    "Brands hidden after their shopping link stopped working",
  "ops.conversion.attributed_quarantine": "Conversions on hold",
  "ops.referral.bonus_pending_overdue": "Referral bonuses waiting too long",
  "ops.conversion.merchant_order_identity_conflict":
    "Order held back as a possible repeat",
  "ops.conversion.floor_skipped_member_tag": "Legacy row named a member",
  "ops.fx.rate_fetch_failed": "Exchange rate unavailable",
  "ops.fx.bot_rate_unavailable": "Bank of Thailand rate unavailable",
  "ops.fx.fallback_rate_refused": "Exchange rate refused for 6 hours",
  "ops.conversion.involve_notice_silence":
    "No Involve order notices for 24 hours",
  "ops.conversion.save_failed": "Order notice could not be saved",
  "ops.conversion.overdue_confirmation":
    "Orders past their shop confirmation time",
  "ops.conversion.payment_overdue": "Approved orders Involve has not paid",
  "ops.conversion.partner_reread_unhealthy": "Partner orders not coming back",
  "ops.conversion.untagged_orders":
    "Orders with no member tag over the weekly level",
  "ops.tracking.taps_vs_conversions":
    "Recorded taps vs tracked conversions (weekly)",
  "ops.tracking.shop_orders_drop":
    "Shops with far fewer orders per tap (daily)",
  "ops.scheduler.heartbeat_healthy": "Scheduled work healthy",
  "ops.scheduler.heartbeat_stale": "Scheduled work has stopped",
  "ops.scheduler.heartbeat_conflict": "Two machines running the scheduled work",
  "ops.account.erasure_incomplete": "Deleted accounts not fully erased",
  "ops.archive.partner_orders_failed": "Monthly orders archive not stored",
  "ops.affiliate.involve_mint_quota_warn": "Tracking links running low",
  "ops.affiliate.programme_rules_changed": "Partner programme rules changed",
  "ops.affiliate.catalogue_short_list":
    "Partner list looked short, nothing was hidden",
  "ops.affiliate.catalogue_brands_hidden":
    "Brands hidden because the partner stopped listing them",
  "ops.affiliate.catalogue_brands_returned": "Hidden brands brought back",
  "pg.connection_errors": "Database connection errors",
  "pg.pool_exhausted": "Database connection pool full",
  "pg.slow_statement": "Slow database statements",
  "pg.serialization_retries": "Database transactions retrying",
  "pg.compute_restart": "Database restart detected",
  "pg.storage_or_cost_budget": "Database storage nearly full",
  "pg.scheduler_lock_owner": "Scheduled work lock is wrong",
};

const ROLE_WORDS: Readonly<Record<string, string>> = {
  superadmin: "Super Admin",
  super_admin: "Super Admin",
  admin: "Admin",
  approver: "Approver",
  accountant: "Accountant",
  support: "Support",
  viewer: "Viewer",
};

export function alertTitle(key: string): string {
  const known = ALERT_TITLES[key];
  if (known) return known;
  const leaf = key.includes(".") ? (key.split(".").pop() ?? key) : key;
  return leaf
    .split("_")
    .filter(Boolean)
    .map((part, index) =>
      index === 0
        ? part.charAt(0).toUpperCase() + part.slice(1)
        : part.toLowerCase(),
    )
    .join(" ");
}

/** One-line "what it is about": the event key, never the mailbox address. */
export function alertAbout(key: string): string {
  return key;
}

export function roleWord(role: string): string {
  const trimmed = role.trim();
  if (!trimmed) return "Admin";
  return ROLE_WORDS[trimmed] ?? ROLE_WORDS[trimmed.toLowerCase()] ?? trimmed;
}

export function formatCopiedRoles(roles: readonly string[]): string {
  if (roles.length === 0) return "Team mailbox only";
  return roles.map(roleWord).join(", ");
}

export function pageSlice<T>(
  rows: readonly T[],
  page: number,
  pageSize: number,
): readonly T[] {
  const start = Math.max(0, (page - 1) * pageSize);
  return rows.slice(start, start + pageSize);
}
