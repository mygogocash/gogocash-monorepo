import {
  OPS_ALERT_EVENT_KEYS,
  type OpsAlertEventKey,
} from './ops-alert-event.catalog';

export { OPS_ALERT_EVENT_KEYS };

/**
 * Admin tiers an alert is copied to, on top of the shared ops mailbox.
 *
 * The console's role names map onto these: "Super admin" is `superadmin`,
 * "Admin" is `approver`. Editors (`support`) and viewers never appear here —
 * they can action none of these alerts, and a copy they cannot act on is noise
 * that teaches people to filter the whole sender.
 */
export type OpsAlertAudienceRole = 'superadmin' | 'approver';

/**
 * Operator's routing decision, 2026-09-03, amended the same day.
 *
 * The two scheduler faults are super-admin only: nobody below super admin can
 * restart a machine or change a service setting, so a copy to the Admin tier
 * would be a page they cannot answer.
 *
 * Withdrawals started super-admin only, on the grounds that the operator
 * handles every payout personally. That was true and still left a hole:
 * `approver` — the console's "Admin" — is the tier the API actually gates
 * withdrawal approval on (`roles.guard` requires `approver` plus
 * `withdraw:approve`). Anyone covering a payout would have had the button and
 * no notice the request existed. Permission and visibility now match.
 *
 * Declared as a total map over the event keys rather than a lookup with a
 * default. A default would let a NEW alert quietly reach the shared mailbox
 * alone — which looks like working software, and is exactly how a routing
 * decision gets lost.
 */
const AUDIENCE_BY_EVENT: Record<
  OpsAlertEventKey,
  readonly OpsAlertAudienceRole[]
> = {
  'ops.withdrawal.requested': ['superadmin', 'approver'],
  'ops.withdrawal.paid': ['superadmin', 'approver'],
  'ops.withdrawal.sla_due': ['superadmin', 'approver'],
  'ops.scheduler.heartbeat_stale': ['superadmin'],
  'ops.scheduler.heartbeat_conflict': ['superadmin'],
  // Migration P1 step 2: the third scheduler fault, same audience.
  'ops.scheduler.heartbeat_owner_missing': ['superadmin'],
  'ops.offers.pending_review_batch': ['superadmin', 'approver'],
  'ops.affiliate.stuck_mint_reservations': ['superadmin', 'approver'],
  'ops.affiliate.tracking_hop_hidden_batch': ['superadmin', 'approver'],
  'ops.conversion.attributed_quarantine': ['superadmin', 'approver'],
  // #3093 — merchant-order fence parked an approval; same conversion operators
  // who handle the on-hold digest.
  'ops.conversion.merchant_order_identity_conflict': ['superadmin', 'approver'],
  // #3130 — the on-hold digest's audience until the email alert plan (#3127)
  // names who gets this one.
  'ops.conversion.untagged_orders': ['superadmin', 'approver'],
  // #3096 — same morning queue as the daily report: Admins watch shop gaps.
  'ops.tracking.taps_vs_conversions': ['superadmin', 'approver'],
  // #3097 — FX outage after a cold deploy; same conversion audience until a
  // dedicated FX on-call list exists.
  'ops.fx.rate_fetch_failed': ['superadmin', 'approver'],
  // #3110 — partner re-read down or 0 rows; same audience as other conversion
  // health until the email alert plan names a narrower list.
  'ops.conversion.partner_reread_unhealthy': ['superadmin', 'approver'],
  // #3133 — notice health / save failures / overdue confirmations. Placeholders
  // until the email alert plan names each audience; same people as the other
  // conversion digests for now.
  'ops.conversion.involve_notice_silence': ['superadmin', 'approver'],
  'ops.conversion.save_failed': ['superadmin', 'approver'],
  'ops.conversion.overdue_confirmation': ['superadmin', 'approver'],
  'ops.scheduler.heartbeat_healthy': ['superadmin', 'approver'],
  'ops.affiliate.involve_mint_quota_warn': ['superadmin', 'approver'],
  // #2781 — a privacy obligation. Escalated by the people who can act on it.
  'ops.account.erasure_incomplete': ['superadmin'],
  // GoGoPass billing mismatches: money a paying member is owed or is being
  // honoured without. Only super admins can act on the store/billing side.
  'ops.gogopass.paid_not_member': ['superadmin'],
  'ops.gogopass.member_not_paid': ['superadmin'],
  // Owner rule "2+ refunds = ops review": the same people who own the
  // GoGoPass billing side decide what happens to the account.
  'ops.gogopass.refund_abuse_review': ['superadmin'],
  // D8. Only a super admin may disable system-issued Daily Rewards coupons
  // (owner decision 2026-09-27); the other brake is a service setting.
  'ops.rewards.daily_checkin_coupon_budget': ['superadmin'],
  // #2878 — the morning queue: Admins send claims to partners, so they get it
  // with the super admins.
  'ops.daily.report': ['superadmin', 'approver'],
  // Contract §9.6 — a stalled USDC withdrawal job is an infrastructure fault,
  // like the scheduler ones: only a super admin can restart a service or
  // change the switch that braked it.
  'ops.solana.flow_stale': ['superadmin'],
  // Solana halt latch (contract §7.8): only a super admin can resume the rail
  // or act on the guardian runbook.
  'ops.solana.rail_halted': ['superadmin'],
  // #3123 — USDC allowlist changes: only a super admin can make or undo one,
  // so only super admins review them.
  'ops.solana.allowlist_changed': ['superadmin'],
};

export function audienceForOpsAlert(
  key: OpsAlertEventKey,
): readonly OpsAlertAudienceRole[] {
  return AUDIENCE_BY_EVENT[key];
}
