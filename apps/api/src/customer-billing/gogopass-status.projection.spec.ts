import {
  projectGoGoPassAdmission,
  projectGoGoPassMembershipStatus,
} from './gogopass-status.projection';

const NOW = new Date('2026-09-29T00:00:00.000Z');
const FUTURE = new Date('2026-10-29T00:00:00.000Z');
const PAST = new Date('2026-09-28T23:59:59.000Z');

const OPTIONS = {
  acceptedEnvironment: 'production' as const,
  entitlementId: 'gogopass',
  productIds: ['gogopass_monthly', 'gogopass_annual'],
};

function membership(over: Record<string, unknown> = {}) {
  return {
    source: 'revenuecat',
    status: 'active',
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_monthly',
    provider_environment: 'production',
    provider_store: 'app_store',
    end_date: FUTURE,
    ...over,
  } as never;
}

function project(over: Record<string, unknown> | null = {}) {
  return projectGoGoPassMembershipStatus(
    over === null ? null : membership(over),
    OPTIONS,
    NOW,
  );
}

describe('projectGoGoPassMembershipStatus', () => {
  describe('isActive (the pre-contract rule, every clause required)', () => {
    it('is active for a verified RevenueCat row inside its period', () => {
      const status = project();
      expect(status.isActive).toBe(true);
      expect(status.status).toBe('active');
      expect(status.currentPeriodEnd).toBe(FUTURE.toISOString());
    });

    it.each([
      ['not RevenueCat', { source: 'admin' }],
      ['status not active', { status: 'expired' }],
      ['another entitlement', { provider_entitlement_id: 'other' }],
      ['product not allowlisted', { provider_product_id: 'rogue_product' }],
      ['no product', { provider_product_id: undefined }],
      ['sandbox environment', { provider_environment: 'sandbox' }],
      ['no environment', { provider_environment: undefined }],
      ['period ended', { end_date: PAST }],
      ['period ends exactly now', { end_date: NOW }],
      ['no end date', { end_date: undefined }],
      ['unparseable end date', { end_date: 'not-a-date' }],
    ])('is inactive when %s', (_label, over) => {
      expect(project(over).isActive).toBe(false);
    });

    it('a null row projects as none with no provider fields', () => {
      expect(project(null)).toEqual({ isActive: false, status: 'none' });
    });

    it('an inactive RevenueCat row reads expired and still reports billingIssue=false', () => {
      const status = project({ end_date: PAST });
      expect(status.status).toBe('expired');
      expect(status.billingIssue).toBe(false);
      expect(status.currentPeriodEnd).toBe(PAST.toISOString());
    });

    it('an admin (manual) row reads none and carries no billing fields', () => {
      const status = project({ source: 'admin' });
      expect(status.status).toBe('none');
      expect(status).not.toHaveProperty('billingIssue');
      expect(status).not.toHaveProperty('currentPeriodEnd');
    });
  });

  describe('status and billingIssue', () => {
    it('reports the provider status while active', () => {
      expect(project({ provider_status: 'grace_period' }).status).toBe(
        'grace_period',
      );
    });

    it.each(['billing_issue', 'grace_period'])(
      'flags a billing issue for %s while active',
      (provider_status) => {
        expect(project({ provider_status }).billingIssue).toBe(true);
      },
    );

    it('never flags a billing issue on an expired row', () => {
      expect(
        project({ provider_status: 'billing_issue', end_date: PAST })
          .billingIssue,
      ).toBe(false);
    });
  });

  describe('periodType (active only)', () => {
    it('emits a known period type', () => {
      expect(project({ provider_period_type: 'trial' }).periodType).toBe(
        'trial',
      );
    });

    it('maps a Play prepaid plan to normal', () => {
      expect(project({ provider_period_type: 'PREPAID' }).periodType).toBe(
        'normal',
      );
    });

    it('omits an unknown period type rather than guessing', () => {
      expect(project({ provider_period_type: 'mystery' })).not.toHaveProperty(
        'periodType',
      );
    });

    it('never shows a trial on an expired row', () => {
      expect(
        project({ provider_period_type: 'trial', end_date: PAST }),
      ).not.toHaveProperty('periodType');
    });
  });

  describe('planChange', () => {
    it.each([
      ['app_store', true],
      ['mac_app_store', true],
      ['play_store', true],
      ['rc_billing', true],
      ['stripe', true],
      ['promotional', false],
      ['amazon', false],
    ])('store %s → allowed=%s', (provider_store, allowed) => {
      expect(project({ provider_store }).planChange).toEqual({ allowed });
    });

    it('is not allowed with no store', () => {
      expect(project({ provider_store: undefined }).planChange).toEqual({
        allowed: false,
      });
    });

    it('is not allowed during a billing issue', () => {
      expect(project({ provider_status: 'billing_issue' }).planChange).toEqual({
        allowed: false,
      });
    });

    it('is omitted on an inactive row', () => {
      expect(project({ end_date: PAST })).not.toHaveProperty('planChange');
    });

    it('reports a valid future pending change and blocks another', () => {
      const at = new Date('2026-10-15T00:00:00.000Z');
      expect(
        project({
          provider_pending_product_id: '  gogopass_annual ',
          provider_pending_change_at: at,
        }).planChange,
      ).toEqual({
        allowed: false,
        effectiveAt: at.toISOString(),
        pendingProductId: 'gogopass_annual',
      });
    });

    it('accepts a pending change date stored as an ISO string', () => {
      expect(
        project({
          provider_pending_product_id: 'gogopass_annual',
          provider_pending_change_at: '2026-10-15T00:00:00.000Z',
        }).planChange,
      ).toMatchObject({ effectiveAt: '2026-10-15T00:00:00.000Z' });
    });

    it.each([
      [
        'same product as current',
        { provider_pending_product_id: 'gogopass_monthly' },
      ],
      ['product not allowlisted', { provider_pending_product_id: 'rogue' }],
      ['blank product', { provider_pending_product_id: '   ' }],
      ['non-string product', { provider_pending_product_id: 42 }],
      ['change already effective', { provider_pending_change_at: PAST }],
      ['change effective exactly now', { provider_pending_change_at: NOW }],
      ['unparseable change date', { provider_pending_change_at: 'soon' }],
      ['numeric change date', { provider_pending_change_at: Date.now() + 1e9 }],
      ['no change date', { provider_pending_change_at: undefined }],
    ])('ignores a pending change when %s', (_label, over) => {
      const status = project({
        provider_pending_product_id: 'gogopass_annual',
        provider_pending_change_at: new Date('2026-10-15T00:00:00.000Z'),
        ...over,
      });
      expect(status.planChange).toEqual({ allowed: true });
    });
  });

  describe('optional passthrough fields', () => {
    it('copies product, store, management URL, willRenew and lastVerifiedAt', () => {
      const verified = new Date('2026-09-28T10:00:00.000Z');
      const status = project({
        provider_management_url: 'https://apps.apple.com/account/subscriptions',
        will_renew: false,
        last_verified_at: verified,
      });
      expect(status).toMatchObject({
        productId: 'gogopass_monthly',
        store: 'app_store',
        managementUrl: 'https://apps.apple.com/account/subscriptions',
        willRenew: false,
        lastVerifiedAt: verified.toISOString(),
      });
    });

    it('omits an unreadable stored date instead of throwing (status must not 500)', () => {
      const status = project({
        end_date: 'not-a-date',
        last_verified_at: 'garbage',
      });
      expect(status.isActive).toBe(false);
      expect(status.status).toBe('expired');
      expect(status).not.toHaveProperty('currentPeriodEnd');
      expect(status).not.toHaveProperty('lastVerifiedAt');
    });

    it('accepts ISO-string dates from a lean read', () => {
      const status = project({
        end_date: FUTURE.toISOString(),
        last_verified_at: '2026-09-28T10:00:00.000Z',
      });
      expect(status.isActive).toBe(true);
      expect(status.currentPeriodEnd).toBe(FUTURE.toISOString());
      expect(status.lastVerifiedAt).toBe('2026-09-28T10:00:00.000Z');
    });

    it('omits willRenew unless it is a real boolean', () => {
      expect(project({ will_renew: 'yes' })).not.toHaveProperty('willRenew');
      expect(project({ will_renew: undefined })).not.toHaveProperty(
        'willRenew',
      );
    });

    it('copies the product id even from an inactive row', () => {
      expect(project({ status: 'expired' }).productId).toBe('gogopass_monthly');
    });
  });
});

describe('projectGoGoPassAdmission', () => {
  it('emits only enrollment when nothing blocks a purchase', () => {
    expect(projectGoGoPassAdmission(undefined, true, 500)).toEqual({
      enrollment: { enrollmentOpen: true, maxMembers: 500 },
    });
  });

  it('derives the legacy reason from the admission reason', () => {
    expect(projectGoGoPassAdmission('pilot_not_invited', true, 500)).toEqual({
      admissionReason: 'pilot_not_invited',
      purchaseBlockedReason: 'pilot_not_invited',
      enrollment: { enrollmentOpen: true, maxMembers: 500 },
    });
  });

  it.each([
    'already_active_other_store',
    'not_in_region',
    'sales_closed',
    'terms_required',
    'unavailable',
  ] as const)(
    'maps the newer reason %s onto the legacy tier_unavailable',
    (reason) => {
      const out = projectGoGoPassAdmission(reason, true, 500);
      expect(out.admissionReason).toBe(reason);
      expect(out.purchaseBlockedReason).toBe('tier_unavailable');
      expect(out.enrollment).not.toHaveProperty('reason');
    },
  );

  it('names capacity on enrollment only when capacity is the blocker', () => {
    expect(
      projectGoGoPassAdmission('pilot_capacity_reached', false, 500),
    ).toEqual({
      admissionReason: 'pilot_capacity_reached',
      purchaseBlockedReason: 'pilot_capacity_reached',
      enrollment: {
        enrollmentOpen: false,
        maxMembers: 500,
        reason: 'pilot_capacity_reached',
      },
    });
    expect(
      projectGoGoPassAdmission('purchase_not_open', false, 500).enrollment,
    ).toEqual({ enrollmentOpen: false, maxMembers: 500 });
  });
});
