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
  it('sends withdrawal requests to super admins, admins and the Accountant', () => {
    // #3113: the Accountant approves withdrawals; owner decision 2 Oct 2026,
    // overdue alerts go to the accountant and the owner.
    for (const key of [
      'ops.withdrawal.requested',
      'ops.withdrawal.paid',
      'ops.withdrawal.sla_due',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual([
        'superadmin',
        'approver',
        'accountant',
      ]);
    }
  });

  // #3473: the payout-details alerts go to the same people as the other
  // withdrawal alerts: requests ending, an ending that could not run, and
  // deadline notices that did not go out.
  it('sends the payout-details alerts to the same tiers as the other withdrawal alerts', () => {
    for (const key of [
      'ops.withdrawal.payout_details_expired',
      'ops.withdrawal.payout_details_expiry_blocked',
      'ops.withdrawal.payout_details_notice_undelivered',
    ] as const) {
      expect(audienceForOpsAlert(key)).toEqual([
        'superadmin',
        'approver',
        'accountant',
      ]);
    }
  });

  // #3113, owner decision on the issue (2 Oct 2026): "no backup approver";
  // "overdue alerts go to the accountant and the owner". The shared ops mailbox
  // is copied on every alert as well.
  it('sends the overdue withdrawal alert to super admins and the Accountant (owner decision, 2 Oct 2026)', () => {
    expect(audienceForOpsAlert('ops.withdrawal.sla_overdue')).toEqual([
      'superadmin',
      'accountant',
    ]);
  });

  it('keeps the Accountant off every alert that is not about withdrawals', () => {
    for (const key of OPS_ALERT_EVENT_KEYS) {
      if (key.startsWith('ops.withdrawal.')) continue;
      expect(audienceForOpsAlert(key)).not.toContain('accountant');
    }
  });

  it('sends the shared operational alerts to super admins and admins', () => {
    for (const key of [
      'ops.offers.pending_review_batch',
      'ops.affiliate.stuck_mint_reservations',
      'ops.affiliate.tracking_hop_hidden_batch',
      'ops.conversion.attributed_quarantine',
      // #3484 S2b: referral bonuses waiting more than 45 days for the partner,
      // for the same conversion operators.
      'ops.referral.bonus_pending_overdue',
      'ops.scheduler.heartbeat_healthy',
      'ops.affiliate.involve_mint_quota_warn',
      // #3097 — orders waiting for an exchange rate: same conversion queue.
      'ops.fx.rate_fetch_failed',
      // #3097 (D7 follow-up) — the Bank of Thailand rate down for a day.
      'ops.fx.bot_rate_unavailable',
      // #5862 (#5869 review R7): a backup rate refused for 6 hours.
      'ops.fx.fallback_rate_refused',
      // #3093 — an approval held back as a possible repeat order: the same
      // conversion operators.
      'ops.conversion.merchant_order_identity_conflict',
      // #4157 — a member-tagged row the 2026-01 floor skipped: the same
      // conversion operators.
      'ops.conversion.floor_skipped_member_tag',
      // #2878 — the daily report is the same people's morning queue.
      'ops.daily.report',
      // #3133 — notice silence, notices not saved, overdue confirmations.
      'ops.conversion.involve_notice_silence',
      'ops.conversion.save_failed',
      'ops.conversion.overdue_confirmation',
      // #3107: approved orders Involve has not paid, for the conversion operators.
      'ops.conversion.payment_overdue',
      // #3110: a partner's orders not coming back, for the conversion operators.
      'ops.conversion.partner_reread_unhealthy',
      // #3130 — untagged orders over the weekly level: the same conversion
      // operators until the email alert plan (#3127) names its own audience.
      'ops.conversion.untagged_orders',
      // #3096: the weekly taps report, the same morning queue as the daily
      // report.
      'ops.tracking.taps_vs_conversions',
      // #3130 slice D: a programme's rules changed; the people who approve
      // and switch programmes on.
      'ops.affiliate.programme_rules_changed',
      // #3112: the short-list guard and the brand hidden / returned emails,
      // the same people as the hidden-brands (tracking hop) alert.
      'ops.affiliate.catalogue_short_list',
      'ops.affiliate.catalogue_brands_hidden',
      'ops.affiliate.catalogue_brands_returned',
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

  it('sends a failed monthly archive to super admins only (#3110)', () => {
    expect(audienceForOpsAlert('ops.archive.partner_orders_failed')).toEqual([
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
});
