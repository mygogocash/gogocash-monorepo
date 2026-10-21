import { createHash } from 'node:crypto';

/**
 * Claim-attach for held `unattributed_manual_link` conversions (#3103).
 *
 * Owner decision (2 Oct 2026): an Involve order that arrived with no member
 * tag is recovered by attaching the member who filed the missing-order claim
 * for it. An HQ approver previews and confirms it as an admin money operation
 * (#2889), and the attach then goes through the conversion lifecycle like any
 * other status change.
 *
 * WHERE THE DECISION LIVES. `attribution_source` on the conversion is set to
 * {@link MEMBER_CLAIM_ATTRIBUTION_SOURCE}, next to the member's `user_id`. Both
 * fields are stripped from every partner payload before ingest and are
 * write-once in the lifecycle, so no partner re-read or postback can set,
 * change or remove them. The decision is NOT read from `raw`: `raw` holds the
 * partner's own fields (an Involve postback copies its whole query string
 * there), so a key in `raw` proves nothing about who made it.
 *
 * `raw` still carries a forensic copy (who, when, which order, why, and the
 * idempotency key), which the ingest carries forward on every later re-read.
 */
export const MEMBER_CLAIM_ATTRIBUTION_SOURCE = 'member_claim';

/** The forensic copy a claim-attach stamps on `raw`. Never trusted. */
export const CLAIM_ATTACH_RAW_FIELDS = [
  'claim_attached_at',
  'claim_attached_by',
  'claim_attached_user_id',
  'claim_attach_order_id',
  'claim_attach_reason',
  'claim_attach_idempotency_key',
] as const;

export type ClaimAttachRecord = Partial<
  Record<(typeof CLAIM_ATTACH_RAW_FIELDS)[number], unknown>
>;

/** The claim-attach fields present on a stored `raw`, and nothing else. */
export function claimAttachRecordOf(raw: unknown): ClaimAttachRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  return Object.fromEntries(
    CLAIM_ATTACH_RAW_FIELDS.filter((field) => source[field] !== undefined).map(
      (field) => [field, source[field]],
    ),
  );
}

/** Stable JSON: keys sorted, dates as ISO strings, ObjectIds as hex. */
function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return JSON.stringify(
      (value as { toHexString: () => string }).toHexString(),
    );
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Fingerprint of everything a claim-attach decision depends on. The money
 * operations preview stores it and the attach recomputes it, so an attach
 * never acts on a row or member that changed after the operator looked.
 */
export function claimAttachStateHash(state: Record<string, unknown>): string {
  return createHash('sha256')
    .update(canonical({ v: 1, ...state }))
    .digest('hex');
}
