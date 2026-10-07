/**
 * Attach member-facing rejection fields to list-check / conversion-all rows
 * (#3131). Server decides type + notice so older app builds get them too.
 */

import {
  classifyRejectionReason,
  isRejectionNetworkStatus,
  type ClassifyRejectionResult,
} from './rejection-reason.classify';
import {
  formatRejectionNotice,
  isRejectionReasonType,
  normalizeRejectionNoticeLocale,
  type RejectionNoticeLocale,
  type RejectionReasonType,
} from './rejection-reason.types';

const QUARANTINED = 'quarantined';

export type RejectionMemberFields = {
  rejection_reason_type: RejectionReasonType;
  rejection_notice: string;
};

function resolveMemberRejectionStatus(row: Record<string, unknown>): string {
  const status = String(row.conversion_status ?? '')
    .trim()
    .toLowerCase();
  if (status === QUARANTINED) {
    return String(row.original_conversion_status ?? '')
      .trim()
      .toLowerCase();
  }
  return status;
}

function resolveBrand(row: Record<string, unknown>): string {
  const display = String(row.offer_name_display ?? '').trim();
  if (display) return display;
  return String(row.offer_name ?? '').trim();
}

export function resolveRejectionReasonType(
  row: Record<string, unknown>,
  noteOverrides?: ReadonlyMap<string, RejectionReasonType> | null,
): ClassifyRejectionResult {
  const status = resolveMemberRejectionStatus(row);
  if (!isRejectionNetworkStatus(status)) {
    return { type: null, unmapped: false, noteKey: '' };
  }

  const stamped = row.rejection_reason_type;
  if (isRejectionReasonType(stamped)) {
    return {
      type: stamped,
      source: 'exact',
      unmapped: false,
      noteKey: '',
    };
  }

  return classifyRejectionReason({
    affiliateRemarks:
      typeof row.affiliate_remarks === 'string' ? row.affiliate_remarks : '',
    conversionStatus: status,
    noteOverrides,
  });
}

export function attachRejectionMemberFields(
  row: Record<string, unknown>,
  locale: RejectionNoticeLocale | string | null | undefined,
  noteOverrides?: ReadonlyMap<string, RejectionReasonType> | null,
): Record<string, unknown> {
  const classified = resolveRejectionReasonType(row, noteOverrides);
  if (!classified.type) {
    return row;
  }
  const fields: RejectionMemberFields = {
    rejection_reason_type: classified.type,
    rejection_notice: formatRejectionNotice({
      brand: resolveBrand(row),
      reasonType: classified.type,
      locale: normalizeRejectionNoticeLocale(
        typeof locale === 'string' ? locale : undefined,
      ),
    }),
  };
  return { ...row, ...fields };
}

export function attachRejectionMemberFieldsToRows(
  rows: Record<string, unknown>[],
  locale: RejectionNoticeLocale | string | null | undefined,
  noteOverrides?: ReadonlyMap<string, RejectionReasonType> | null,
): Record<string, unknown>[] {
  return rows.map((row) =>
    attachRejectionMemberFields(row, locale, noteOverrides),
  );
}
