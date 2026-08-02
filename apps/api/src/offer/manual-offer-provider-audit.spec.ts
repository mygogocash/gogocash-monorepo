import {
  manualOfferProviderAuditToken,
  manualOfferTrackingLinkFingerprint,
} from './manual-offer-provider-audit';

function auditInput() {
  return {
    target: 'mongo.internal/gogocash',
    manual: {
      id: '507f1f77bcf86cd799439011',
      offerId: 116955730846111,
      name: 'Lazada',
      status: 'approved',
      disabled: false,
      trackingLink: 'https://example.test/click',
      maxCap: 500,
      currency: 'THB',
      flowType: 'three_step',
      trackingPeriodMode: 'manual',
      trackingDays: 7,
      confirmDays: 30,
      updatedAt: new Date('2026-07-30T12:00:00.000Z'),
    },
    provider: {
      id: '507f191e810c19729de860ea',
      offerId: 4648,
      merchantId: 103494,
      name: 'Lazada Talent (TH)',
      source: 'involve',
      disabled: false,
      reservationOfferId: undefined,
      updatedAt: new Date('2026-07-30T11:00:00.000Z'),
    },
  };
}

describe('manualOfferProviderAuditToken', () => {
  it('is deterministic for the exact reviewed rows', () => {
    expect(manualOfferProviderAuditToken(auditInput())).toBe(
      manualOfferProviderAuditToken(auditInput()),
    );
  });

  it.each([
    ['tracking link', { trackingLink: 'https://example.test/changed' }],
    ['max cap', { maxCap: 250 }],
    ['currency', { currency: 'USD' }],
    ['disabled state', { disabled: true }],
    ['row version', { updatedAt: new Date('2026-07-30T12:01:00.000Z') }],
  ])('changes when the reviewed manual %s changes', (_label, change) => {
    const before = auditInput();
    const after = auditInput();
    Object.assign(after.manual, change);

    expect(manualOfferProviderAuditToken(after)).not.toBe(
      manualOfferProviderAuditToken(before),
    );
  });

  it('distinguishes a missing value from an explicit null provider source', () => {
    const missing = auditInput();
    delete (missing.provider as { source?: string | null }).source;
    const explicitNull = auditInput();
    explicitNull.provider.source = null;

    expect(manualOfferProviderAuditToken(missing)).not.toBe(
      manualOfferProviderAuditToken(explicitNull),
    );
  });

  it('fingerprints the reviewed destination without exposing it', () => {
    const link = auditInput().manual.trackingLink;
    const fingerprint = manualOfferTrackingLinkFingerprint(link);

    expect(fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(fingerprint).not.toContain(String(link));
    expect(manualOfferTrackingLinkFingerprint(undefined)).toBeNull();
  });
});
