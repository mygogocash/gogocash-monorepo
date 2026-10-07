/**
 * Client-side mirror of the API's `canonicalConversionStatus`
 * (apps/api/src/common/conversion-status.ts).
 *
 * #3107: Involve `paid` is Confirmed / withdrawable and stays distinct from
 * `approved` (partner-approved-not-paid). Display greens for either settled
 * spelling use {@link isApprovedConversionStatus}; Confirmed / withdrawable
 * is `paid` only ({@link isConfirmedConversionStatus}).
 *
 * Trim BEFORE lowercasing, exactly as the API does, so '  PAID  ' and 'Paid'
 * resolve the same way. A read must never invent a status — absent stays ''.
 */
export function canonicalConversionStatus(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

/** Partner-approved or partner-paid (quest / lifetime style reads). */
export function isApprovedConversionStatus(value: unknown): boolean {
  const status = canonicalConversionStatus(value);
  return status === "approved" || status === "paid";
}

/** #3107 Confirmed — partner has paid GGC. */
export function isConfirmedConversionStatus(value: unknown): boolean {
  return canonicalConversionStatus(value) === "paid";
}

/**
 * Mirror of the API's `isReleasableOriginalConversionStatus`
 * (`apps/api/src/common/conversion-status.ts`). Admin must not import the API
 * package.
 *
 * Exact match only — do not fold `paid`, and do not trim/lowercase. A release
 * restores the status the row already stored.
 */
const RELEASABLE_QUARANTINE_ORIGINAL_STATUSES = [
  "approved",
  "paid",
  "pending",
] as const;

export function isReleasableOriginalConversionStatus(status: unknown): boolean {
  return (
    typeof status === "string" &&
    (RELEASABLE_QUARANTINE_ORIGINAL_STATUSES as readonly string[]).includes(
      status,
    )
  );
}
