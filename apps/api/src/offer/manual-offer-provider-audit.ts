import { createHash } from 'node:crypto';

export interface ManualOfferProviderAuditInput {
  target: string;
  manual: {
    id: string;
    offerId: number;
    name?: string;
    status?: string;
    disabled?: boolean;
    trackingLink?: string;
    maxCap?: number;
    currency?: string;
    flowType?: string;
    trackingPeriodMode?: string;
    trackingDays?: number;
    confirmDays?: number;
    updatedAt?: Date;
  };
  provider: {
    id: string;
    offerId: number;
    merchantId: number;
    name?: string;
    source?: string | null;
    disabled?: boolean;
    reservationOfferId?: number;
    updatedAt?: Date;
  };
}

function auditValue(value: unknown): unknown {
  if (value === undefined) return { state: 'missing' };
  if (value instanceof Date) return value.toISOString();
  return value;
}

/**
 * Binds the operator's approval to the exact catalogue rows reviewed during
 * dry-run without exposing either tracking link in the report.
 */
export function manualOfferProviderAuditToken(
  input: ManualOfferProviderAuditInput,
): string {
  const payload = [
    ['contract', 'manual-offer-provider-audit-v1'],
    ['target', input.target],
    ['manual.id', input.manual.id],
    ['manual.offerId', input.manual.offerId],
    ['manual.name', auditValue(input.manual.name)],
    ['manual.status', auditValue(input.manual.status)],
    ['manual.disabled', auditValue(input.manual.disabled)],
    ['manual.trackingLink', auditValue(input.manual.trackingLink)],
    ['manual.maxCap', auditValue(input.manual.maxCap)],
    ['manual.currency', auditValue(input.manual.currency)],
    ['manual.flowType', auditValue(input.manual.flowType)],
    ['manual.trackingPeriodMode', auditValue(input.manual.trackingPeriodMode)],
    ['manual.trackingDays', auditValue(input.manual.trackingDays)],
    ['manual.confirmDays', auditValue(input.manual.confirmDays)],
    ['manual.updatedAt', auditValue(input.manual.updatedAt)],
    ['provider.id', input.provider.id],
    ['provider.offerId', input.provider.offerId],
    ['provider.merchantId', input.provider.merchantId],
    ['provider.name', auditValue(input.provider.name)],
    ['provider.source', auditValue(input.provider.source)],
    ['provider.disabled', auditValue(input.provider.disabled)],
    [
      'provider.reservationOfferId',
      auditValue(input.provider.reservationOfferId),
    ],
    ['provider.updatedAt', auditValue(input.provider.updatedAt)],
  ];

  return `sha256:${createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')}`;
}

export function manualOfferTrackingLinkFingerprint(
  trackingLink: string | undefined,
): string | null {
  if (!trackingLink) return null;
  return `sha256:${createHash('sha256').update(trackingLink).digest('hex')}`;
}
