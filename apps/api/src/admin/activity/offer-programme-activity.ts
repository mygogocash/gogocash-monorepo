/**
 * #3982 — programme (offer) activity for Brand change history.
 *
 * Admin PATCH /admin/update-offer and partner catalogue syncs record field
 * before/after values here. Brand-scoped history finds these rows via
 * `metadata.brand_id` (and subject_ids). Cashback-allowed answers keep their
 * own `offer.cashback_allowed.updated` action and are not duplicated.
 */

import {
  diffActivityFields,
  type AdminActivityFieldChange,
} from './admin-activity-changes';

/** Programme fields Brand change history cares about (#3982). */
export const OFFER_PROGRAMME_AUDIT_FIELDS = [
  'commission_store',
  // #4969: the GoGoCash fee mode, Auto or Manual.
  'fee_mode',
  'competitor_rates',
  'max_cap',
  'product_type',
  'all_product_types',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'flow_type',
  'tracking_subtitle',
  'confirm_subtitle',
  'custom_terms',
  'note_to_user',
  'affiliate_network_id',
  'deeplink_store_id',
  'tracking_link',
  'merchant_domains',
  'shop_now_url',
  'disabled',
] as const;

/** Commercial fields a partner sync may rewrite (#3982 part 2). */
export const PARTNER_SYNC_COMMERCIAL_AUDIT_FIELDS = [
  'commissions',
  'special_commissions',
  'currency',
  'commission_tracking',
  'tracking_type',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'commission_store',
  'max_cap',
] as const;

const FIELD_LABELS: Record<string, string> = {
  commission_store: 'cashback rate',
  fee_mode: 'GoGoCash fee',
  competitor_rates: 'competitor rates',
  max_cap: 'max cap',
  product_type: 'product types',
  all_product_types: 'all product types',
  upsize_start_date: 'upsize start date',
  upsize_end_date: 'upsize end date',
  upsize_start_time: 'upsize start time',
  upsize_end_time: 'upsize end time',
  upsize_special_commission: 'upsize rate',
  upsize_max_cap: 'upsize max cap',
  upsize_all_product_types: 'upsize all product types',
  upsize_product_types: 'upsize product types',
  tracking_period_mode: 'tracking period mode',
  tracking_mode: 'tracking mode',
  confirm_mode: 'confirm mode',
  tracking_days: 'tracking days',
  confirm_days: 'confirm days',
  flow_type: 'flow type',
  tracking_subtitle: 'tracking subtitle',
  confirm_subtitle: 'confirm subtitle',
  custom_terms: 'terms',
  note_to_user: 'note to user',
  affiliate_network_id: 'affiliate network',
  deeplink_store_id: 'deeplink store id',
  tracking_link: 'tracking link',
  merchant_domains: 'merchant domains',
  shop_now_url: 'shop now page',
  disabled: 'switched off',
  commissions: 'partner commissions',
  special_commissions: 'special commissions',
  currency: 'currency',
  commission_tracking: 'commission tracking',
  tracking_type: 'tracking type',
  validation_terms: 'validation terms',
  payment_terms: 'payment terms',
};

const MONEY_FIELDS = new Set([
  'max_cap',
  'upsize_max_cap',
  'commission_store',
  'upsize_special_commission',
]);

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function programmeDisplayName(offer: {
  offer_name?: unknown;
  offer_name_display?: unknown;
  _id?: unknown;
}): string {
  return (
    text(offer.offer_name_display) ||
    text(offer.offer_name) ||
    String(offer._id ?? 'programme')
  );
}

export function brandIdOf(offer: { brand_id?: unknown }): string | null {
  if (offer.brand_id == null || offer.brand_id === '') return null;
  return String(offer.brand_id);
}

/**
 * What an absent audited key reads as. #4969: a program that never saved a
 * GoGoCash fee mode is Auto, so its first Auto save is not a change.
 */
const FIELD_ABSENT_VALUES: Record<string, unknown> = { fee_mode: 'auto' };

/** Snapshot only the audited keys from a stored offer / patch. */
function offerProgrammeAuditRow(
  row: Record<string, unknown>,
  fields: readonly string[] = OFFER_PROGRAMME_AUDIT_FIELDS,
): Record<string, unknown> {
  return Object.fromEntries(
    fields.map((field) => [
      field,
      row[field] ?? FIELD_ABSENT_VALUES[field] ?? null,
    ]),
  );
}

function formatAuditValue(field: string, value: unknown): string {
  if (value == null) return 'none';
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (MONEY_FIELDS.has(field)) {
      return Number.isInteger(value) ? `${value}.00` : value.toFixed(2);
    }
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value.trim() || 'none';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field.replaceAll('_', ' ');
}

function moneyUnit(field: string, currency: unknown): string {
  if (!MONEY_FIELDS.has(field)) return '';
  if (field === 'commission_store' || field === 'upsize_special_commission') {
    return '%';
  }
  const code = text(currency).toUpperCase();
  return code ? ` ${code}` : '';
}

/**
 * One human line for Brand change history, e.g.
 * "Changed max cap on Shopee TH - CPS: 400.00 → 500.00 THB".
 */
export function summarizeOfferProgrammeChanges(args: {
  program: string;
  changes: readonly AdminActivityFieldChange[];
  currency?: unknown;
  prefix?: string;
}): string {
  const { program, changes, currency } = args;
  const prefix = args.prefix ?? 'Changed';
  if (changes.length === 0) return `${prefix} ${program}`;
  const clauses = changes.map((change) => {
    const unit = moneyUnit(change.field, currency);
    const from = formatAuditValue(change.field, change.from);
    const to = formatAuditValue(change.field, change.to);
    // Issue wording puts the unit once on the after value: "400.00 → 500.00 THB".
    const toText = unit && to !== 'none' ? `${to}${unit}` : to;
    return `${fieldLabel(change.field)}: ${from} → ${toText}`;
  });
  if (clauses.length === 1) {
    return `${prefix} ${fieldLabel(changes[0].field)} on ${program}: ${clauses[0].split(': ').slice(1).join(': ')}`;
  }
  return `${prefix} ${program}: ${clauses.join('; ')}`;
}

export function diffOfferProgrammeFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[] = OFFER_PROGRAMME_AUDIT_FIELDS,
): AdminActivityFieldChange[] {
  return diffActivityFields(
    offerProgrammeAuditRow(before, fields),
    offerProgrammeAuditRow(after, fields),
    fields,
  );
}

/** Metadata every programme activity row should carry for brand history. */
export function offerProgrammeActivityMetadata(args: {
  brandId: string | null;
  changes: readonly AdminActivityFieldChange[];
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  const brandId = args.brandId;
  return {
    changes: args.changes.map((c) => ({
      field: c.field,
      from: c.from,
      to: c.to,
    })),
    ...(brandId ? { brand_id: brandId, subject_ids: [brandId] } : {}),
    ...args.extra,
  };
}

export function partnerSyncHideSummary(args: {
  actorLabel: string;
  program: string;
}): string {
  return `${args.actorLabel} hid ${args.program} · Partner sync`;
}

export function partnerSyncReturnSummary(args: {
  actorLabel: string;
  program: string;
}): string {
  return `${args.actorLabel} brought ${args.program} back · Partner sync`;
}

export function partnerSyncCommercialSummary(args: {
  actorLabel: string;
  program: string;
  changes: readonly AdminActivityFieldChange[];
  currency?: unknown;
}): string {
  const detail = summarizeOfferProgrammeChanges({
    program: args.program,
    changes: args.changes,
    currency: args.currency,
    prefix: 'Changed',
  });
  // Drop the leading "Changed" so we can lead with the partner name.
  const rest = detail.replace(/^Changed\s+/, '');
  return `${args.actorLabel} changed ${rest} · Partner sync`;
}
