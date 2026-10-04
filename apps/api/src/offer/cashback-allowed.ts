import { ConflictException } from '@nestjs/common';

/**
 * #2874 / #2879: whether the partner lets us run cashback on a programme.
 *
 * Some partner programmes are approved for us but only for another promotion
 * method. Shopee TH KOL (Involve 5030) is the first: Involve allows Social
 * Media only, and cashback is not allowed. Sending cashback traffic there risks
 * rejected conversions and trouble with the partner account, and customers
 * who tap it may never be paid.
 *
 * `offer.cashback_allowed === false` marks such a programme. It is separate
 * from the admin Live switch (`disabled`) on purpose: the Live switch is
 * flipped for many reasons and flipped back, while this records the partner's
 * terms. A programme with `cashback_allowed: false` stays out of every browse
 * and mint query even if someone switches it back on.
 *
 * Absent or `true` means allowed, so every existing row keeps working with no
 * migration. The query form (`$ne: false`) matches absent fields for the same
 * reason.
 *
 * #3112 (epic #3127, A2/G1): "Partner allows cashback" has no default and must
 * be answered before a programme goes live. Every new partner-sync row is born
 * `cashback_allowed: null` (nobody has answered yet) together with
 * `status: 'pending_review'` and `disabled: true`, so it is never served. The
 * server refuses to approve or switch it on until an admin answers Yes or No
 * (`assertCashbackAllowedAnswered`). Serving is deliberately unchanged: the
 * clause below and its in-memory twin still treat only `false` as disallowed.
 */

export const CASHBACK_ALLOWED_CLAUSE = {
  cashback_allowed: { $ne: false as const },
};

/** In-memory twin of `CASHBACK_ALLOWED_CLAUSE`. Keep the two in step. */
export function isCashbackAllowedOffer(offer: {
  cashback_allowed?: unknown;
}): boolean {
  return offer.cashback_allowed !== false;
}

/** Error code the admin reads when a go-live waits on the cashback answer. */
export const CASHBACK_ALLOWED_UNANSWERED = 'CASHBACK_ALLOWED_UNANSWERED';

/**
 * #3112: an admin has answered "Partner allows cashback" Yes or No. `null`
 * (a new partner row) and a missing field (a row from before the question)
 * are both unanswered here: approving or switching a programme on is going
 * live, and that needs an answer on record whatever the row's age.
 */
export function isCashbackAllowedAnswered(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

/**
 * Refuses a write that would put a programme live (approve, switch on,
 * attach to a brand) while "Partner allows cashback" is unanswered. Callers
 * pass the answer the row will have after the write: the stored value, or the
 * answer sent in the same request.
 */
export function assertCashbackAllowedAnswered(value: unknown): void {
  if (isCashbackAllowedAnswered(value)) return;
  throw new ConflictException({
    statusCode: 409,
    code: CASHBACK_ALLOWED_UNANSWERED,
    message:
      'Answer "Partner allows cashback" (Yes or No) before this programme can be approved or switched on.',
  });
}

/**
 * Programmes we know the partner does not allow cashback on. The code does not
 * act on this list: the guard reads `cashback_allowed` on the row, and the
 * owner sets it. `audit:cashback-disallowed-offers` reads this list to show
 * which known programmes are still unflagged or still live.
 */
export const KNOWN_CASHBACK_DISALLOWED_PROGRAMMES: ReadonlyArray<{
  source: string;
  offer_id: number;
  label: string;
  evidence: string;
}> = [
  {
    source: 'involve',
    offer_id: 5030,
    label: 'Shopee TH - KOL',
    evidence:
      'Involve account, 26 Sep 2026: promotion method Social Media only, cashback not allowed (#2874).',
  },
];
