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
 * Operator's routing decision, 2026-09-03.
 *
 * Withdrawals and the two scheduler faults are super-admin only: the operator
 * handles payouts personally, and nobody below super admin can restart a
 * machine or change a service setting. Everything else is shared work, so both
 * tiers get it.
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
  'ops.withdrawal.requested': ['superadmin'],
  'ops.scheduler.heartbeat_stale': ['superadmin'],
  'ops.scheduler.heartbeat_conflict': ['superadmin'],
  'ops.offers.pending_review_batch': ['superadmin', 'approver'],
  'ops.affiliate.stuck_mint_reservations': ['superadmin', 'approver'],
  'ops.affiliate.tracking_hop_hidden_batch': ['superadmin', 'approver'],
  'ops.conversion.attributed_quarantine': ['superadmin', 'approver'],
  'ops.scheduler.heartbeat_healthy': ['superadmin', 'approver'],
  'ops.affiliate.involve_mint_quota_warn': ['superadmin', 'approver'],
};

export function audienceForOpsAlert(
  key: OpsAlertEventKey,
): readonly OpsAlertAudienceRole[] {
  return AUDIENCE_BY_EVENT[key];
}
