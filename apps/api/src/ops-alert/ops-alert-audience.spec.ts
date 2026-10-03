import {
  OPS_ALERT_EVENT_KEYS,
  audienceForOpsAlert,
} from './ops-alert-audience';

/**
 * Who each alert reaches, beyond the shared ops mailbox.
 *
 * Set by the operator on 2026-09-03, amended the same day to add the Admin
 * tier to withdrawals. Two tiers only: `superadmin` and `approver` (the console
 * calls it "Admin"). Editors and viewers are deliberately excluded — they
 * cannot action any of these.
 */
describe('audienceForOpsAlert', () => {
  /**
   * Only the scheduler faults. Nobody below super admin can restart a machine
   * or change a service setting, so a copy to the Admin tier would be a page
   * they cannot answer.
   */
  it('sends infrastructure faults to super admins alone', () => {
    for (const key of [
      'ops.scheduler.heartbeat_stale',
      'ops.scheduler.heartbeat_conflict',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual(['superadmin']);
    }
  });

  /**
   * Withdrawals reach the Admin tier as well, amended by the operator on
   * 2026-09-03 after the first routing shipped.
   *
   * `approver` is the tier the API actually gates withdrawal approval on
   * (`roles.guard` requires `approver` + `withdraw:approve`). Leaving it off
   * this list gave the people who press Approve no notice a request had
   * arrived — fine while the operator handles every payout personally, and a
   * blind spot the moment anyone covers for them.
   */
  it('sends withdrawal requests to super admins and admins', () => {
    expect(audienceForOpsAlert('ops.withdrawal.requested')).toEqual([
      'superadmin',
      'approver',
    ]);
    expect(audienceForOpsAlert('ops.withdrawal.paid')).toEqual([
      'superadmin',
      'approver',
    ]);
    expect(audienceForOpsAlert('ops.withdrawal.sla_due')).toEqual([
      'superadmin',
      'approver',
    ]);
  });

  it('sends the shared operational alerts to super admins and admins', () => {
    for (const key of [
      'ops.offers.pending_review_batch',
      'ops.affiliate.stuck_mint_reservations',
      'ops.affiliate.tracking_hop_hidden_batch',
      'ops.conversion.attributed_quarantine',
      'ops.scheduler.heartbeat_healthy',
      'ops.affiliate.involve_mint_quota_warn',
      // #2878 — the daily report is the same people's morning queue.
      'ops.daily.report',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual(['superadmin', 'approver']);
    }
  });

  it('sends an incomplete account erasure to super admins only (#2781)', () => {
    // A privacy obligation, not an operational queue: the people who can
    // escalate it, not everyone who handles withdrawals.
    expect(audienceForOpsAlert('ops.account.erasure_incomplete')).toEqual([
      'superadmin',
    ]);
  });

  it('sends GoGoPass billing mismatches to super admins only', () => {
    // Money owed to or by a paying member; only super admins can act on the
    // store and billing side.
    for (const key of [
      'ops.gogopass.paid_not_member',
      'ops.gogopass.member_not_paid',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual(['superadmin']);
    }
  });

  it('routes the GoGoPass refund review (2+ refunds, owner rule) to super admins, as the other GoGoPass billing alerts', () => {
    expect(audienceForOpsAlert('ops.gogopass.refund_abuse_review')).toEqual([
      'superadmin',
    ]);
  });

  it('sends the Daily Rewards coupon budget alert to super admins only (D8)', () => {
    // Only a super admin may disable system-issued Daily Rewards coupons
    // (owner decision 2026-09-27), and the other brake is a service setting.
    expect(
      audienceForOpsAlert('ops.rewards.daily_checkin_coupon_budget'),
    ).toEqual(['superadmin']);
  });

  /**
   * #2990 — the watcher's balance alerts: only a super admin can move USDC or
   * SOL from the treasury into the vault or the fee wallet.
   */
  it('sends the Solana vault and fee-wallet balance alerts to super admins only', () => {
    for (const key of [
      'ops.solana.vault_low',
      'ops.solana.fee_payer_low',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual(['superadmin']);
    }
  });

  /**
   * #2990 — one USDC payout needs a person: Admins hold `withdraw:approve`
   * and the row actions (reverify, retry, cancel), so they get it with the
   * super admins.
   */
  it('sends a USDC payout that needs review to super admins and admins', () => {
    expect(audienceForOpsAlert('ops.solana.payout_needs_review')).toEqual([
      'superadmin',
      'approver',
    ]);
  });

  it('sends the Solana halt latch alert to super admins only (contract §7.8)', () => {
    // Only a super admin can resume the rail or act on the guardian runbook.
    expect(audienceForOpsAlert('ops.solana.rail_halted')).toEqual([
      'superadmin',
    ]);
  });

  /**
   * Contract §9.6. A stalled Solana loop is an infrastructure fault like the
   * scheduler ones: only a super admin can restart a service or change the
   * switch that braked it.
   */
  it('sends a stalled USDC withdrawal job to super admins only', () => {
    expect(audienceForOpsAlert('ops.solana.flow_stale')).toEqual([
      'superadmin',
    ]);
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

  it('sends USDC allowlist changes to super admins only (#3123)', () => {
    // Only a super admin can add or remove an allowlist entry (contract v0
    // §7.3), so only they can review or undo one.
    expect(audienceForOpsAlert('ops.solana.allowlist_changed')).toEqual([
      'superadmin',
    ]);
  });
});
