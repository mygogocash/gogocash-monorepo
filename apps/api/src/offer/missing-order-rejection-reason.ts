/**
 * Why a partner rejected a member's missing-order claim, in the reasons the
 * owner worded (13 Nov 2026). The member reads one line per reason; the words
 * live in the app's en/th/vi catalogue, never here.
 *
 * The vocabulary is mirrored in `packages/contracts/src/missing-order.ts`,
 * which the customer app reads. The API keeps its own copy because it takes
 * `@gogocash/contracts` for types only, and
 * `missing-order-rejection-reason.contract-parity.spec.ts` turns drift into a
 * red build.
 *
 * Two ways a reason arrives:
 *  1. The partner turned the claim into an order and rejected it. The claim
 *     sync reads that order's own rejection reason type
 *     (`claimReasonFromConversionTypes`).
 *  2. The partner refused the claim in its own tool. Its refusal text arrives
 *     with the claim history export (`classifyClaimRejectionNote`).
 *
 * Nothing here changes a status or moves money. A note we cannot sort gives no
 * reason, and the member reads the general line.
 */

export const MISSING_ORDER_REJECTION_REASONS = [
  'no_matching_click',
  'cancelled_or_returned',
  'terms_not_met',
  'cannot_track',
  'campaign_stopped',
  'wrong_details',
  'past_window',
  'already_tracked',
] as const;

export type MissingOrderRejectionReason =
  (typeof MISSING_ORDER_REJECTION_REASONS)[number];

export function isMissingOrderRejectionReason(
  value: unknown,
): value is MissingOrderRejectionReason {
  return (
    typeof value === 'string' &&
    (MISSING_ORDER_REJECTION_REASONS as readonly string[]).includes(value)
  );
}

/** An order's rejection reason type (conversion-rejection-reason.ts) → the claim's. */
const CONVERSION_TYPE_TO_CLAIM_REASON: Readonly<
  Record<string, MissingOrderRejectionReason>
> = {
  // "Not match with advertiser report": the shop's report has no matching click.
  shop_cant_find: 'no_matching_click',
  another_link: 'no_matching_click',
  cancelled_or_returned: 'cancelled_or_returned',
  item_no_earn: 'terms_not_met',
  shop_decided: 'terms_not_met',
  repeat: 'already_tracked',
};

/** The first rejected order line that names a reason decides the claim's. */
export function claimReasonFromConversionTypes(
  types: readonly unknown[],
): MissingOrderRejectionReason | null {
  for (const type of types) {
    if (typeof type !== 'string') continue;
    const reason = CONVERSION_TYPE_TO_CLAIM_REASON[type];
    if (reason) return reason;
  }
  return null;
}

/**
 * Involve's published claim refusal reasons (help centre, "Why a Missing
 * Conversion Request May Be Rejected", read 13 Nov 2026). Narrow on purpose,
 * and the first match wins: a wrong reason is worse than the general line.
 * "Reported too early" has no entry: Involve's form blocks it (owner).
 */
const CLAIM_NOTE_RULES: ReadonlyArray<{
  readonly reason: MissingOrderRejectionReason;
  readonly pattern: RegExp;
}> = [
  {
    reason: 'past_window',
    pattern: /\b(late\s+submission|after\s+90\s+days|90[\s-]?day)\b/i,
  },
  {
    reason: 'already_tracked',
    pattern: /\b(duplicate|already\s+(tracked|reported|claimed))\b/i,
  },
  {
    reason: 'cancelled_or_returned',
    pattern:
      /\b(cancel+ed?|refund(ed|s)?|returned|failed\s+payment|payment\s+failed)\b/i,
  },
  {
    reason: 'campaign_stopped',
    pattern: /\boffer\s+(inactive|paused|expired|ended)\b/i,
  },
  {
    reason: 'cannot_track',
    pattern: /\bunsupported\s+(device|platform|app)\b/i,
  },
  {
    reason: 'terms_not_met',
    pattern:
      /\b(cookie\s+(period|validity)|prohibited\s+promotion|brand\s+bidding|incentivi[sz]ed)\b/i,
  },
  {
    reason: 'wrong_details',
    pattern:
      /\b(incorrect|incomplete|wrong\s+order|missing\s+(mandatory|field))\b/i,
  },
  {
    reason: 'no_matching_click',
    pattern:
      /\b(no\s+matching\s+click|not\s+match\s+with\s+advertiser\s+report)\b/i,
  },
];

export function classifyClaimRejectionNote(
  note: unknown,
): MissingOrderRejectionReason | null {
  if (typeof note !== 'string' || note.trim() === '') return null;
  return (
    CLAIM_NOTE_RULES.find(({ pattern }) => pattern.test(note))?.reason ?? null
  );
}
