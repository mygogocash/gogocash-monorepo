/**
 * GoGoQuest Sponsor & Partner Connect — MVP-E contract (PRD §10).
 *
 * Source of truth: docs/prd/PRD-gogoquest-sponsor-partner-connect-ENG-READY-2026-09-06.md
 * Version 1.0-DRAFT-ENG. API keeps a runtime copy under apps/api/src/sponsor/
 * fenced by sponsor.contract-parity.spec.ts (SWC cannot load this package).
 *
 * Money: PRD speaks THB decimals; platform stores integer satang (1 THB = 100
 * satang). Never IEEE float on the money path.
 */

import { cutMoneyToMinor } from 'src/withdraw/cut-money';

export const SPONSOR_ENTITY_LEGAL_NAME =
  'GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP / หจก. โกโก โฮลดิ้ง' as const;

export const SPONSOR_ENTITY_REG = '0323568000161' as const;

export const SPONSOR_PARTNER_TYPES = ['ecom', 'saas'] as const;
export type SponsorPartnerType = (typeof SPONSOR_PARTNER_TYPES)[number];

export const SPONSOR_ACCOUNT_STATUSES = [
  'prospect',
  'active',
  'suspended',
  'closed',
] as const;
export type SponsorAccountStatus = (typeof SPONSOR_ACCOUNT_STATUSES)[number];

export const SPONSOR_CAMPAIGN_STATUSES = [
  'draft',
  'pending_payment',
  'paid',
  'live',
  'closed',
  'reconciled',
] as const;
export type SponsorCampaignStatus = (typeof SPONSOR_CAMPAIGN_STATUSES)[number];

export const SPONSORED_MISSION_STATUSES = [
  'draft',
  'approved',
  'live',
  'paused',
  'ended',
] as const;
export type SponsoredMissionStatus =
  (typeof SPONSORED_MISSION_STATUSES)[number];

export const SPONSOR_LINK_DESTINATION_KINDS = [
  'affiliate_wrap',
  'saas_redirect',
] as const;
export type SponsorLinkDestinationKind =
  (typeof SPONSOR_LINK_DESTINATION_KINDS)[number];

export const SPONSOR_INVOICE_KINDS = ['slot', 'cpa'] as const;
export type SponsorInvoiceKind = (typeof SPONSOR_INVOICE_KINDS)[number];

export const SPONSOR_INVOICE_STATUSES = [
  'draft',
  'pending_signoff',
  'issued',
  'paid',
  'void',
] as const;
export type SponsorInvoiceStatus = (typeof SPONSOR_INVOICE_STATUSES)[number];

export const SPONSOR_CPA_TYPES = ['fixed_thb', 'percent_gmv'] as const;
export type SponsorCpaType = (typeof SPONSOR_CPA_TYPES)[number];

export const SPONSOR_SKUS = ['spark', 'launch'] as const;
export type SponsorSku = (typeof SPONSOR_SKUS)[number];

/** MVP placement is Quest board only (PRD §10.3 / §15.1). */
export const SPONSOR_PLACEMENTS = ['quest_board'] as const;
export type SponsorPlacement = (typeof SPONSOR_PLACEMENTS)[number];

/**
 * AttributionEvent.type — ecom MVP-E uses click/track/confirm/reject.
 * SaaS types are ingested via POST /v1/partner/events (MVP-S #2467).
 */
export const ATTRIBUTION_EVENT_TYPES = [
  'click',
  'track',
  'confirm',
  'reject',
  'trial_started',
  'activated',
  'paid_converted',
] as const;
export type AttributionEventType = (typeof ATTRIBUTION_EVENT_TYPES)[number];

export const ECOM_ATTRIBUTION_EVENT_TYPES = [
  'click',
  'track',
  'confirm',
  'reject',
] as const;
export type EcomAttributionEventType =
  (typeof ECOM_ATTRIBUTION_EVENT_TYPES)[number];

export const SAAS_ATTRIBUTION_EVENT_TYPES = [
  'trial_started',
  'activated',
  'paid_converted',
] as const;
export type SaasAttributionEventType =
  (typeof SAAS_ATTRIBUTION_EVENT_TYPES)[number];

export const DEFAULT_SPONSOR_ATTR_WINDOW_DAYS = 7;

export const SPONSOR_ACCOUNT_TRANSITIONS: Record<
  SponsorAccountStatus,
  readonly SponsorAccountStatus[]
> = {
  prospect: ['active', 'closed'],
  active: ['suspended', 'closed'],
  suspended: ['active', 'closed'],
  closed: [],
};

export const SPONSOR_CAMPAIGN_TRANSITIONS: Record<
  SponsorCampaignStatus,
  readonly SponsorCampaignStatus[]
> = {
  draft: ['pending_payment', 'closed'],
  pending_payment: ['paid', 'closed'],
  paid: ['live', 'closed'],
  live: ['closed'],
  closed: ['reconciled'],
  reconciled: [],
};

export const SPONSORED_MISSION_TRANSITIONS: Record<
  SponsoredMissionStatus,
  readonly SponsoredMissionStatus[]
> = {
  draft: ['approved', 'ended'],
  approved: ['live', 'ended'],
  live: ['paused', 'ended'],
  paused: ['live', 'ended'],
  ended: [],
};

export const SPONSOR_INVOICE_TRANSITIONS: Record<
  SponsorInvoiceStatus,
  readonly SponsorInvoiceStatus[]
> = {
  draft: ['pending_signoff', 'paid', 'void'],
  pending_signoff: ['issued', 'void'],
  issued: ['paid', 'void'],
  paid: [],
  void: [],
};

export function canTransition<S extends string>(
  table: Record<S, readonly S[]>,
  from: S,
  to: S,
): boolean {
  const allowed = table[from];
  if (!allowed) return false;
  return (allowed as readonly string[]).includes(to);
}

export class SponsorLiveGateError extends Error {
  readonly code = 'MISSION_SLOT_UNPAID';

  constructor(message = 'Sponsored mission cannot go live while slot unpaid') {
    super(message);
    this.name = 'SponsorLiveGateError';
  }
}

export class SponsorBadgeGateError extends Error {
  readonly code = 'MISSION_BADGE_REQUIRED';

  constructor(
    message = 'Sponsored mission cannot go live without Sponsored badge requirement',
  ) {
    super(message);
    this.name = 'SponsorBadgeGateError';
  }
}

export type MissionLiveGateInput = {
  /** Campaign has completed PromptPay / mark-slot-paid (status paid or beyond). */
  campaignSlotPaid: boolean;
  /** PRD: SponsorCampaign.slot_exception_unpaid_live — Kunanon/Wut only. */
  slotExceptionUnpaidLive: boolean;
};

export type SponsoredBadgeGateInput = {
  /** PRD AD-8 / #2465 — must be true before publish. */
  sponsoredBadgeRequired: boolean;
};

/**
 * Mission → live is refused unless the campaign slot is paid, or the
 * unpaid-live exception flag is set (Kunanon/Wut).
 */
export function assertMissionLiveGate(input: MissionLiveGateInput): void {
  if (input.campaignSlotPaid || input.slotExceptionUnpaidLive) return;
  throw new SponsorLiveGateError();
}

/**
 * Mission → live is refused unless the Sponsored badge requirement is
 * satisfiable (Art-owned chrome). Data path defaults the flag true; flipping
 * it off blocks publish (#2465).
 */
export function assertSponsoredBadgeGate(input: SponsoredBadgeGateInput): void {
  if (input.sponsoredBadgeRequired === true) return;
  throw new SponsorBadgeGateError();
}

export function campaignStatusImpliesSlotPaid(
  status: SponsorCampaignStatus,
): boolean {
  return (
    status === 'paid' ||
    status === 'live' ||
    status === 'closed' ||
    status === 'reconciled'
  );
}

/**
 * Map wallet / affiliate conversion_status → AttributionEvent.type for ecom.
 * PRD: pending → track (not billable); confirmed → confirm (billable);
 * rejected → reject (not billable). Platform stores confirmed as approved
 * (legacy paid folds to approved).
 */
export function mapWalletStatusToAttributionType(
  status: unknown,
): 'track' | 'confirm' | 'reject' {
  const normalized = String(status ?? '')
    .trim()
    .toLowerCase();
  if (
    normalized === 'approved' ||
    normalized === 'paid' ||
    normalized === 'confirmed' ||
    normalized === 'validated' ||
    normalized === 'success'
  ) {
    return 'confirm';
  }
  if (
    normalized === 'rejected' ||
    normalized === 'reversed' ||
    normalized === 'cancelled' ||
    normalized === 'canceled' ||
    normalized === 'declined'
  ) {
    return 'reject';
  }
  return 'track';
}

/**
 * Ecom CPA billable only on confirm + successful click join inside window.
 * Pending/reject never billable. Points pending ≠ CPA (Decision B).
 */
export function isEcomAttributionBillable(input: {
  type: AttributionEventType;
  clickJoinedWithinWindow: boolean;
}): boolean {
  return input.type === 'confirm' && input.clickJoinedWithinWindow;
}

/**
 * SaaS CPA billable only on activated/paid_converted with valid signature
 * and SY-7 click join. trial_started is funnel-only (never billable).
 */
export function isSaasAttributionBillable(input: {
  type: AttributionEventType;
  signatureValid: boolean;
  clickJoinedWithinWindow: boolean;
}): boolean {
  if (input.type === 'trial_started') return false;
  if (input.type !== 'activated' && input.type !== 'paid_converted') {
    return false;
  }
  return (
    input.signatureValid === true && input.clickJoinedWithinWindow === true
  );
}

export function saasEventRequiresSy7(type: AttributionEventType): boolean {
  return type === 'activated' || type === 'paid_converted';
}

/**
 * THB major units → satang (integer), cut toward zero, never rounded
 * (#3106). Rejects non-finite / negative.
 */
export function thbToSatang(thb: number): number {
  if (!Number.isFinite(thb) || thb < 0) {
    throw new Error('thbToSatang: amount must be a finite non-negative number');
  }
  return cutMoneyToMinor(thb);
}

export function satangToThb(satang: number): number {
  if (!Number.isFinite(satang) || !Number.isInteger(satang)) {
    throw new Error('satangToThb: satang must be a finite integer');
  }
  return satang / 100;
}
