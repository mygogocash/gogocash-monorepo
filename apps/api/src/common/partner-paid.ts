import mongoose from 'mongoose';
/**
 * #3484 S1: the partner's own status word, and the one predicate that reads it
 * (the partner-paid signal). The ingest that writes the word and the settle step
 * that will read it share this module, so both agree on what counts as paid.
 *
 * `partner_status` is the LAST word the ingest accepted, not the latest: an
 * out-of-order `approved` can follow `paid`. The paid signal is
 * `partner_paid_at`, which is set once and never moves.
 */

/** A partner status word the ingest recorded, and the network that sent it. */
export type PartnerStatusReceipt = { network: string; word: string };

/**
 * The partner's status word, trimmed and lower-cased, before any fold to
 * `approved`. Undefined when the feed sent no usable word: an absent word is
 * never invented as `pending`.
 */
export function partnerStatusWord(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const word = value.trim().toLowerCase();
  return word === '' ? undefined : word;
}

/**
 * True only when Involve's own word says the order is paid: the timestamp the
 * ingest set on the first Involve `paid` read, the last accepted word reading
 * `paid`, or a legacy row still stored as `paid`. Only Involve rows and rows
 * without a source count. AccessTrade `success` or `paid` and Optimise
 * `validated` never count (decision D). The current `conversion_status` is not
 * read here, so a caller that pays out must check it separately.
 */
/**
 * The sources decision D lets count as partner-paid: Involve, and a row with no
 * source at all. Shared with the ops digest, which uses the same rule to tell a
 * re-sync that can settle a bonus from one that never can (#3484 S2b M4).
 */
export function isPartnerPaidSource(source: unknown): boolean {
  return source === undefined || source === null || source === 'involve';
}

export function isPartnerPaidConversion(row: Record<string, unknown>): boolean {
  if (!isPartnerPaidSource(row.source)) return false;
  if (row.partner_paid_at !== undefined && row.partner_paid_at !== null) {
    return true;
  }
  if (row.partner_status === 'paid') return true;
  return row.conversion_status === 'paid';
}

/**
 * The Mongo filter twin of {@link isPartnerPaidConversion}, for queries. Each
 * clause mirrors one branch of the predicate, and the spec checks the two agree
 * row for row. Built fresh on every call, because Mongoose mutates filters.
 */
export function partnerPaidConversionMongoMatch(): Record<string, unknown> {
  return {
    $or: [
      {
        source: mongoose.trusted({ $in: ['involve', null] }),
        partner_paid_at: mongoose.trusted({ $ne: null }),
      },
      {
        source: mongoose.trusted({ $in: ['involve', null] }),
        partner_status: 'paid',
      },
      {
        source: mongoose.trusted({ $in: ['involve', null] }),
        conversion_status: 'paid',
      },
    ],
  };
}

/**
 * The `partner_status` word to keep when a legacy `paid` row is folded to
 * `approved` (#3484 S1 review L7), or null when the fold writes none. Only an
 * Involve or no-source row carries the partner's paid word (decision D), and only
 * a stored `paid` spelling, in any case or padding, is that word. `Approved`
 * writes nothing, because that spelling never said paid.
 */
export function partnerPaidWordToKeep(
  row: Record<string, unknown>,
): { partner_status: 'paid' } | null {
  const source = row.source;
  if (source !== undefined && source !== null && source !== 'involve') {
    return null;
  }
  const status = row.conversion_status;
  if (typeof status !== 'string' || status.trim().toLowerCase() !== 'paid') {
    return null;
  }
  return { partner_status: 'paid' };
}
