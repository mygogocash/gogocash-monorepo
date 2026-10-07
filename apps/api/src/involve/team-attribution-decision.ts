/**
 * #3108 — durable team decisions on attribution holds.
 *
 * A reviewed release stamps `raw.released_at` / `raw.released_by`. A claim-attach
 * stamps `raw.claim_attached_user_id` (+ who/when) via #3103 /
 * `claim-attach-unattributed`. Partner re-reads rebuild the payload from the
 * network and would otherwise re-run `applyAttributionQuarantine` and undo the
 * decision within ~12h.
 *
 * These helpers are the single read/merge surface so every ingest lane honors
 * the same stamps.
 */

import {
  CLAIM_ATTACHED_AT,
  CLAIM_ATTACHED_BY,
  CLAIM_ATTACHED_USER_ID,
  readClaimAttachedUserId,
} from './claim-attach-unattributed';

export {
  CLAIM_ATTACHED_AT,
  CLAIM_ATTACHED_BY,
  CLAIM_ATTACHED_USER_ID,
  readClaimAttachedUserId,
};

export const RELEASED_AT = 'released_at';
export const RELEASED_BY = 'released_by';

export type TeamAttributionDecision =
  | { kind: 'released' }
  | { kind: 'claim_attached'; userId: string };

function rawRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

export function hasReleasedDecision(raw: unknown): boolean {
  return rawRecord(raw)[RELEASED_AT] !== undefined;
}

/**
 * Prefer claim-attach (rewrites ownership) over release (keeps existing
 * member, just stops re-quarantine). A row can carry both after a release
 * then a later attach; claim-attach wins for the matched-mint decision.
 */
export function readTeamAttributionDecision(
  raw: unknown,
): TeamAttributionDecision | null {
  const claimUserId = readClaimAttachedUserId(raw);
  if (claimUserId) {
    return { kind: 'claim_attached', userId: claimUserId };
  }
  if (hasReleasedDecision(raw)) {
    return { kind: 'released' };
  }
  return null;
}

/** Keys that must survive a provider re-read `$set` of `raw`. */
const PRESERVED_DECISION_KEYS = [
  RELEASED_AT,
  RELEASED_BY,
  'released_from_status',
  'release_note',
  'release_refused_at',
  'release_refused_by',
  'release_refused_reason',
  'hold_kept_at',
  'hold_kept_by',
  'hold_kept_note',
  CLAIM_ATTACHED_AT,
  CLAIM_ATTACHED_BY,
  CLAIM_ATTACHED_USER_ID,
  'claim_attach_note',
  'claim_attach_order_id',
  'original_conversion_status',
  'original_flag_reason',
] as const;

/**
 * Merge stored team-decision stamps into an inbound payload's `raw` so the
 * lifecycle `$set` of `raw` cannot erase them on a partner re-read.
 */
export function preserveTeamDecisionStamps(
  payload: Record<string, unknown>,
  existingRaw: unknown,
): Record<string, unknown> {
  const existing = rawRecord(existingRaw);
  const inbound = rawRecord(payload.raw);
  const merged: Record<string, unknown> = { ...inbound };
  for (const key of PRESERVED_DECISION_KEYS) {
    if (merged[key] === undefined && existing[key] !== undefined) {
      merged[key] = existing[key];
    }
  }
  return {
    ...payload,
    raw: merged,
  };
}
