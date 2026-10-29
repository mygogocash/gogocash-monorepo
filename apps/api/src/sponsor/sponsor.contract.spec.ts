import {
  ATTRIBUTION_EVENT_TYPES,
  DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
  SPONSOR_ACCOUNT_STATUSES,
  SPONSOR_ACCOUNT_TRANSITIONS,
  SPONSOR_CAMPAIGN_STATUSES,
  SPONSOR_CAMPAIGN_TRANSITIONS,
  SPONSOR_ENTITY_REG,
  SPONSORED_MISSION_TRANSITIONS,
  SponsorLiveGateError,
  SponsorBadgeGateError,
  assertMissionLiveGate,
  assertSponsoredBadgeGate,
  campaignStatusImpliesSlotPaid,
  canTransition,
  isEcomAttributionBillable,
  isSaasAttributionBillable,
  mapWalletStatusToAttributionType,
  saasEventRequiresSy7,
  satangToThb,
  thbToSatang,
} from './sponsor.contract';

describe('sponsor.contract status machines (PRD §10)', () => {
  it('given unpaid slot and no exception > then mission live gate throws MISSION_SLOT_UNPAID', () => {
    expect(() =>
      assertMissionLiveGate({
        campaignSlotPaid: false,
        slotExceptionUnpaidLive: false,
      }),
    ).toThrow(SponsorLiveGateError);
    try {
      assertMissionLiveGate({
        campaignSlotPaid: false,
        slotExceptionUnpaidLive: false,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(SponsorLiveGateError);
      expect((error as SponsorLiveGateError).code).toBe('MISSION_SLOT_UNPAID');
    }
  });

  it('given unpaid slot + slot_exception_unpaid_live > then mission live gate allows', () => {
    expect(() =>
      assertMissionLiveGate({
        campaignSlotPaid: false,
        slotExceptionUnpaidLive: true,
      }),
    ).not.toThrow();
  });

  it('given campaign paid > then mission live gate allows', () => {
    expect(() =>
      assertMissionLiveGate({
        campaignSlotPaid: true,
        slotExceptionUnpaidLive: false,
      }),
    ).not.toThrow();
  });

  it('given sponsored_badge_required false > then badge gate throws MISSION_BADGE_REQUIRED', () => {
    expect(() =>
      assertSponsoredBadgeGate({ sponsoredBadgeRequired: false }),
    ).toThrow(SponsorBadgeGateError);
    try {
      assertSponsoredBadgeGate({ sponsoredBadgeRequired: false });
    } catch (error) {
      expect(error).toBeInstanceOf(SponsorBadgeGateError);
      expect((error as SponsorBadgeGateError).code).toBe(
        'MISSION_BADGE_REQUIRED',
      );
    }
  });

  it('given sponsored_badge_required true > then badge gate allows', () => {
    expect(() =>
      assertSponsoredBadgeGate({ sponsoredBadgeRequired: true }),
    ).not.toThrow();
  });

  it('campaignStatusImpliesSlotPaid matches paid and beyond', () => {
    expect(campaignStatusImpliesSlotPaid('draft')).toBe(false);
    expect(campaignStatusImpliesSlotPaid('pending_payment')).toBe(false);
    expect(campaignStatusImpliesSlotPaid('paid')).toBe(true);
    expect(campaignStatusImpliesSlotPaid('live')).toBe(true);
    expect(campaignStatusImpliesSlotPaid('closed')).toBe(true);
    expect(campaignStatusImpliesSlotPaid('reconciled')).toBe(true);
  });

  it('refuses illegal mission transition ended→live', () => {
    expect(canTransition(SPONSORED_MISSION_TRANSITIONS, 'ended', 'live')).toBe(
      false,
    );
  });

  it('allows campaign draft → pending_payment', () => {
    expect(
      canTransition(SPONSOR_CAMPAIGN_TRANSITIONS, 'draft', 'pending_payment'),
    ).toBe(true);
  });

  it('allows account prospect → active', () => {
    expect(
      canTransition(SPONSOR_ACCOUNT_TRANSITIONS, 'prospect', 'active'),
    ).toBe(true);
    expect(SPONSOR_ACCOUNT_STATUSES).toContain('prospect');
    expect(SPONSOR_CAMPAIGN_STATUSES).toContain('pending_payment');
  });
});

describe('sponsor.contract ecom billable rules', () => {
  it('maps approved/paid wallet status → confirm', () => {
    expect(mapWalletStatusToAttributionType('approved')).toBe('confirm');
    expect(mapWalletStatusToAttributionType('paid')).toBe('confirm');
    expect(mapWalletStatusToAttributionType(' confirmed ')).toBe('confirm');
  });

  it('maps pending → track and rejected → reject', () => {
    expect(mapWalletStatusToAttributionType('pending')).toBe('track');
    expect(mapWalletStatusToAttributionType('rejected')).toBe('reject');
  });

  it('pending/reject never billable even with click join', () => {
    expect(
      isEcomAttributionBillable({
        type: 'track',
        clickJoinedWithinWindow: true,
      }),
    ).toBe(false);
    expect(
      isEcomAttributionBillable({
        type: 'reject',
        clickJoinedWithinWindow: true,
      }),
    ).toBe(false);
  });

  it('confirm + click join within window → billable', () => {
    expect(
      isEcomAttributionBillable({
        type: 'confirm',
        clickJoinedWithinWindow: true,
      }),
    ).toBe(true);
  });

  it('confirm without click join → not billable', () => {
    expect(
      isEcomAttributionBillable({
        type: 'confirm',
        clickJoinedWithinWindow: false,
      }),
    ).toBe(false);
  });

  it('default attr window is 7 days', () => {
    expect(DEFAULT_SPONSOR_ATTR_WINDOW_DAYS).toBe(7);
  });

  it('entity reg matches GOGO HOLDING tax id', () => {
    expect(SPONSOR_ENTITY_REG).toBe('0323568000161');
  });

  it('reserves SaaS attribution types without making them ecom-billable', () => {
    expect(ATTRIBUTION_EVENT_TYPES).toContain('activated');
    expect(
      isEcomAttributionBillable({
        type: 'activated',
        clickJoinedWithinWindow: true,
      }),
    ).toBe(false);
  });
});

describe('sponsor.contract SaaS billable rules (SY-7 / #2467)', () => {
  it('trial_started is never billable even with signature + click', () => {
    expect(
      isSaasAttributionBillable({
        type: 'trial_started',
        signatureValid: true,
        clickJoinedWithinWindow: true,
      }),
    ).toBe(false);
    expect(saasEventRequiresSy7('trial_started')).toBe(false);
  });

  it('activated/paid_converted billable only with signature + click join', () => {
    expect(
      isSaasAttributionBillable({
        type: 'activated',
        signatureValid: true,
        clickJoinedWithinWindow: true,
      }),
    ).toBe(true);
    expect(
      isSaasAttributionBillable({
        type: 'paid_converted',
        signatureValid: true,
        clickJoinedWithinWindow: true,
      }),
    ).toBe(true);
    expect(
      isSaasAttributionBillable({
        type: 'activated',
        signatureValid: true,
        clickJoinedWithinWindow: false,
      }),
    ).toBe(false);
    expect(
      isSaasAttributionBillable({
        type: 'activated',
        signatureValid: false,
        clickJoinedWithinWindow: true,
      }),
    ).toBe(false);
    expect(saasEventRequiresSy7('activated')).toBe(true);
    expect(saasEventRequiresSy7('paid_converted')).toBe(true);
  });
});

describe('sponsor.contract money helpers', () => {
  it('converts THB to satang without float drift on common amounts', () => {
    expect(thbToSatang(100)).toBe(10000);
    expect(thbToSatang(1.5)).toBe(150);
    expect(satangToThb(10000)).toBe(100);
  });

  it('cuts THB to satang, never rounds up (#3106)', () => {
    expect(thbToSatang(12.349)).toBe(1234);
    expect(thbToSatang(0.009)).toBe(0);
  });

  it('settles float noise, so a whole satang is never lost (#3106)', () => {
    expect(thbToSatang(6.37)).toBe(637);
    expect(thbToSatang(12.34)).toBe(1234);
    expect(thbToSatang(0.1 + 0.2)).toBe(30);
    // 1.15 x 100 is 114.99999999999999 in binary: a bare Math.trunc gives 114.
    expect(thbToSatang(1.15)).toBe(115);
  });

  it('still rejects a negative or non-finite amount', () => {
    expect(() => thbToSatang(-0.01)).toThrow(
      'thbToSatang: amount must be a finite non-negative number',
    );
    expect(() => thbToSatang(Number.NaN)).toThrow(
      'thbToSatang: amount must be a finite non-negative number',
    );
  });
});
