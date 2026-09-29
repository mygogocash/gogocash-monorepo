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
