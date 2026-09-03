import {
  OPS_ALERT_EVENT_KEYS,
  audienceForOpsAlert,
} from './ops-alert-audience';

/**
 * Who each alert reaches, beyond the shared ops mailbox.
 *
 * Set by the operator on 2026-09-03. Two tiers only: `superadmin` and
 * `approver` (the console calls it "Admin"). Editors and viewers are
 * deliberately excluded — they cannot action any of these.
 */
describe('audienceForOpsAlert', () => {
  it('sends money and infrastructure alerts to super admins alone', () => {
    for (const key of [
      'ops.withdrawal.requested',
      'ops.scheduler.heartbeat_stale',
      'ops.scheduler.heartbeat_conflict',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual(['superadmin']);
    }
  });

  it('sends the shared operational alerts to super admins and admins', () => {
    for (const key of [
      'ops.offers.pending_review_batch',
      'ops.affiliate.stuck_mint_reservations',
      'ops.affiliate.tracking_hop_hidden_batch',
      'ops.conversion.attributed_quarantine',
      'ops.scheduler.heartbeat_healthy',
      'ops.affiliate.involve_mint_quota_warn',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual(['superadmin', 'approver']);
    }
  });

  /**
   * Every declared alert must have an audience. A missing entry would silently
   * reach the shared mailbox only — which looks like working software and is
   * how a routing decision gets quietly lost.
   */
  it('assigns an audience to every declared alert', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      const audience = audienceForOpsAlert(key);
      expect(audience.length).toBeGreaterThan(0);
      expect(audience).toContain('superadmin');
    }
  });

  /** Editors and viewers can action none of these, so they receive none. */
  it('never routes to a role that cannot act on the alert', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      expect(audienceForOpsAlert(key)).not.toContain('support');
      expect(audienceForOpsAlert(key)).not.toContain('viewer');
    }
  });
});
