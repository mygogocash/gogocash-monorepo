/**
 * Member-facing payout-detail correction (#Option A).
 *
 * Admin flags a reserved bank-transfer row as `awaiting_payout_details` and
 * names which snapshot fields are wrong. The member then submits replacement
 * identifiers. Amounts stay frozen; staff never type the customer's number.
 */
import { isPayoutAccountNumberChanged } from './withdraw-returned';

export const PAYOUT_CORRECTION_FIELDS = [
  'account_number',
  'account_name',
  'bank_name',
] as const;

export type PayoutCorrectionField = (typeof PAYOUT_CORRECTION_FIELDS)[number];

export function isPayoutCorrectionField(
  value: unknown,
): value is PayoutCorrectionField {
  return (PAYOUT_CORRECTION_FIELDS as readonly string[]).includes(
    String(value ?? '')
      .trim()
      .toLowerCase(),
  );
}

/**
 * Accept a JSON array, a comma-separated form field, or already-canonical
 * strings. Drops blanks and unknown tokens so a typo cannot invent a field.
 */
export function normalizePayoutCorrectionFields(
  value: unknown,
): PayoutCorrectionField[] {
  const raw: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
  const unique: PayoutCorrectionField[] = [];
  for (const item of raw) {
    const canonical = String(item ?? '')
      .trim()
      .toLowerCase();
    if (isPayoutCorrectionField(canonical) && !unique.includes(canonical)) {
      unique.push(canonical);
    }
  }
  return unique;
}

/** The payout identifiers a correction or a method edit leaves on the account. */
export type PayoutIdentifiers = Record<PayoutCorrectionField, string>;

/**
 * True when `next` changes every field the row flagged (the account number
 * when none is named). One rule for the correction endpoint and the
 * payout-method editor (#3113), so a returned transfer is "fixed" the same way
 * on both. The account number is compared by the rule the returned-transfer
 * block uses (`isSamePayoutAccount`): re-entering the same number with dashes,
 * dots, full-width or Thai digits is not a fix, and neither is a PromptPay
 * phone re-entered with or without its leading 0.
 */
export function payoutCorrectionSatisfiedBy(
  row: Partial<Record<PayoutCorrectionField, unknown>> & {
    payout_correction_fields?: unknown;
  },
  next: PayoutIdentifiers,
): boolean {
  const flagged = normalizePayoutCorrectionFields(row.payout_correction_fields);
  const mustChange: readonly PayoutCorrectionField[] =
    flagged.length > 0 ? flagged : ['account_number'];
  return mustChange.every((field) => {
    const before = String(row[field] ?? '').trim();
    const after = String(next[field] ?? '').trim();
    return field === 'account_number'
      ? isPayoutAccountNumberChanged(
          { accountNumber: before, bankName: row.bank_name },
          { accountNumber: after, bankName: next.bank_name },
        )
      : after !== before;
  });
}
