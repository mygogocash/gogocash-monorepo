/**
 * Claim-attach for held `unattributed_manual_link` conversions (#3103 / #3108).
 *
 * Owner decision (2 Oct 2026): recover untagged Involve rows by attaching the
 * member who filed the missing-order claim. The decision must survive every
 * later partner re-read — otherwise admin Re-sync re-quarantines within 12h.
 *
 * Raw stamps (additive, never replace `raw`):
 *   claim_attached_at / claim_attached_by / claim_attached_user_id
 *   claim_attach_note / claim_attach_order_id (optional)
 */

export const CLAIM_ATTACHED_AT = 'claim_attached_at';
export const CLAIM_ATTACHED_BY = 'claim_attached_by';
export const CLAIM_ATTACHED_USER_ID = 'claim_attached_user_id';
export const CLAIM_ATTACH_NOTE = 'claim_attach_note';
export const CLAIM_ATTACH_ORDER_ID = 'claim_attach_order_id';

const OBJECT_ID_HEX_24 = /^[0-9a-fA-F]{24}$/;

/**
 * Read a durable claim-attach decision from a conversion's `raw` bag.
 * Returns null when absent or malformed — ingest must then use provider tags.
 */
export function readClaimAttachedUserId(
  raw: unknown,
): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = (raw as Record<string, unknown>)[CLAIM_ATTACHED_USER_ID];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return OBJECT_ID_HEX_24.test(trimmed) ? trimmed : null;
}

/** #3103 cohort — Involve conversion ids that only need partner Re-sync. */
export const ISSUE_3103_RESYNC_CONVERSION_IDS = [
  '687946395',
  '687946394',
  '678004800',
  '678004322',
] as const;

/**
 * #3103 held row — owner decided credit via member claim.
 * Order 1118418530280252 → conversion 787184292 → user 69633368bff67c7fc8e5c7c2.
 */
export const ISSUE_3103_CLAIM_ATTACH = {
  conversionId: '787184292',
  userId: '69633368bff67c7fc8e5c7c2',
  orderId: '1118418530280252',
  note: 'Owner decision 2 Oct 2026 (#3103): credit via member missing-order claim',
} as const;

export type Issue3103PlanAction =
  | {
      kind: 'resync';
      conversionId: string;
      effect: 'PATCH /admin/update-conversion/:id → JobService.syncConversionByConversionId';
    }
  | {
      kind: 'claim_attach';
      conversionId: string;
      userId: string;
      orderId: string;
      note: string;
      effect: 'attach member on unattributed_manual_link then restore partner status';
    };

/** Pure plan for the #3103 cohort — no I/O. Default dry-run prints this. */
export function buildIssue3103Plan(): Issue3103PlanAction[] {
  return [
    ...ISSUE_3103_RESYNC_CONVERSION_IDS.map(
      (conversionId): Issue3103PlanAction => ({
        kind: 'resync',
        conversionId,
        effect:
          'PATCH /admin/update-conversion/:id → JobService.syncConversionByConversionId',
      }),
    ),
    {
      kind: 'claim_attach',
      conversionId: ISSUE_3103_CLAIM_ATTACH.conversionId,
      userId: ISSUE_3103_CLAIM_ATTACH.userId,
      orderId: ISSUE_3103_CLAIM_ATTACH.orderId,
      note: ISSUE_3103_CLAIM_ATTACH.note,
      effect:
        'attach member on unattributed_manual_link then restore partner status',
    },
  ];
}
