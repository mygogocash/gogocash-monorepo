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
 *
 * `accountant` (#3113) is the built-in role that approves withdrawals. It
 * gets the withdrawal alerts only: owner decision 2 Oct 2026, overdue alerts
 * go to the accountant and the owner.
 */
export type OpsAlertAudienceRole = 'superadmin' | 'approver' | 'accountant';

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
  // #3113: the Accountant approves withdrawals, so it hears about them. The
  // Admin tier keeps them while it can still approve (the switch is off).
  'ops.withdrawal.requested': ['superadmin', 'approver', 'accountant'],
  'ops.withdrawal.paid': ['superadmin', 'approver', 'accountant'],
  'ops.withdrawal.sla_due': ['superadmin', 'approver', 'accountant'],
  // #3473: a payout-details request ended at its deadline, and an ending that
  // could not run. The same people as the other withdrawal alerts.
  'ops.withdrawal.payout_details_expired': [
    'superadmin',
    'approver',
    'accountant',
  ],
  'ops.withdrawal.payout_details_expiry_blocked': [
    'superadmin',
    'approver',
    'accountant',
  ],
  // #3473: deadline notices that did not go out. The same people again.
  'ops.withdrawal.payout_details_notice_undelivered': [
    'superadmin',
    'approver',
    'accountant',
  ],
  // #3113, owner decision on the issue (2 Oct 2026): no backup approver;
  // overdue alerts go to the accountant and the owner. The shared ops mailbox
  // is copied on every alert as well.
  'ops.withdrawal.sla_overdue': ['superadmin', 'accountant'],
  'ops.scheduler.heartbeat_stale': ['superadmin'],
  'ops.scheduler.heartbeat_conflict': ['superadmin'],
  'ops.offers.pending_review_batch': ['superadmin', 'approver'],
  'ops.affiliate.stuck_mint_reservations': ['superadmin', 'approver'],
  'ops.affiliate.tracking_hop_hidden_batch': ['superadmin', 'approver'],
  'ops.conversion.attributed_quarantine': ['superadmin', 'approver'],
  // #3484 S2b: referral bonuses waiting more than 45 days for the partner; the
  // same conversion operators as the on-hold digest.
  'ops.referral.bonus_pending_overdue': ['superadmin', 'approver'],
  // #3093 — an approval held back as a possible repeat order; the same
  // conversion operators who handle the on-hold digest.
  'ops.conversion.merchant_order_identity_conflict': ['superadmin', 'approver'],
  // #4157: a member-tagged row the floor skipped, for the same conversion
  // operators as the other conversion alerts.
  'ops.conversion.floor_skipped_member_tag': ['superadmin', 'approver'],
  // #3097 — orders waiting for an exchange rate; same audience as the other
  // conversion alerts until a dedicated FX on-call list exists.
  'ops.fx.rate_fetch_failed': ['superadmin', 'approver'],
  // #3097 (D7 follow-up): the Bank of Thailand rate down for a day; the same
  // people as the exchange-rate alert above.
  'ops.fx.bot_rate_unavailable': ['superadmin', 'approver'],
  // #5862 (#5869 review R7): a backup rate refused for 6 hours, so orders
  // wait for a rate; the same people as the exchange-rate alerts above.
  'ops.fx.fallback_rate_refused': ['superadmin', 'approver'],
  // #3133 — notice silence, notices not saved, orders past their confirmation
  // time. The same people as the other conversion alerts until the email
  // alert plan names each audience.
  'ops.conversion.involve_notice_silence': ['superadmin', 'approver'],
  'ops.conversion.save_failed': ['superadmin', 'approver'],
  'ops.conversion.overdue_confirmation': ['superadmin', 'approver'],
  // #3107: approved orders Involve has not paid; the same conversion operators.
  'ops.conversion.payment_overdue': ['superadmin', 'approver'],
  // #3110: a partner's orders not coming back; the same conversion operators.
  'ops.conversion.partner_reread_unhealthy': ['superadmin', 'approver'],
  // #3130 — untagged orders over the weekly level: the same conversion
  // operators until the email alert plan (#3127) names who gets this one.
  'ops.conversion.untagged_orders': ['superadmin', 'approver'],
  // #3096: the weekly taps report is the same morning queue as the daily
  // report (#2878), so the same people get it.
  'ops.tracking.taps_vs_conversions': ['superadmin', 'approver'],
  // #3133 F2: the daily shop orders watch, for the same people as the weekly
  // taps report until the email alert plan names its audience.
  'ops.tracking.shop_orders_drop': ['superadmin', 'approver'],
  'ops.scheduler.heartbeat_healthy': ['superadmin', 'approver'],
  'ops.affiliate.involve_mint_quota_warn': ['superadmin', 'approver'],
  // #2781 — a privacy obligation. Escalated by the people who can act on it.
  'ops.account.erasure_incomplete': ['superadmin'],
  // #3110: a privacy copy that did not store; the people who can fix storage.
  'ops.archive.partner_orders_failed': ['superadmin'],
  // #4336 slice B2 review M1: member merges are Super Admin only.
  'ops.member_merge.late_sweep_failed': ['superadmin'],
  // #2878 — the morning queue: Admins send claims to partners, so they get it
  // with the super admins.
  'ops.daily.report': ['superadmin', 'approver'],
  // #3130 slice D: the people who approve and switch programmes on.
  'ops.affiliate.programme_rules_changed': ['superadmin', 'approver'],
  // #3112: the same people as the hidden-brands (tracking hop) alert.
  'ops.affiliate.catalogue_short_list': ['superadmin', 'approver'],
  'ops.affiliate.catalogue_brands_hidden': ['superadmin', 'approver'],
  'ops.affiliate.catalogue_brands_returned': ['superadmin', 'approver'],
  // #5438: the people who approve programs and set their caps.
  'ops.affiliate.partner_currency_held': ['superadmin', 'approver'],
  // #6431: the database alerts are infrastructure, so Super Admins only. The
  // shared ops mailbox is always copied, and it is where the four owner labels
  // (backend-platform, infra-oncall, infra-billing, ops-oncall) all land for now.
  'pg.connection_errors': ['superadmin'],
  'pg.pool_exhausted': ['superadmin'],
  'pg.slow_statement': ['superadmin'],
  'pg.serialization_retries': ['superadmin'],
  'pg.compute_restart': ['superadmin'],
  'pg.storage_or_cost_budget': ['superadmin'],
  'pg.scheduler_lock_owner': ['superadmin'],
};

export function audienceForOpsAlert(
  key: OpsAlertEventKey,
): readonly OpsAlertAudienceRole[] {
  return AUDIENCE_BY_EVENT[key];
}
