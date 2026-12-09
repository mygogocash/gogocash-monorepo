import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Model } from 'mongoose';
import { MongoOfferCashbackAllowedAdapter } from './offer-cashback-allowed.mongo.adapter';
import { OfferCashbackAllowedPort } from './offer-cashback-allowed.port';
import type { Offer, OfferSource } from './schemas/offer.schema';

/**
 * The reads below go through `OfferCashbackAllowedPort`. Callers outside the
 * offer module still pass the model they already hold (#6398, #6403), and it
 * is wrapped here. A caller behind the data-access layer passes a ready-made
 * reader instead, which is used as it is: `InvolveService` passes the one its
 * own read port hands out (#6465 Part 5b). Either way the reads and the rule
 * below are the same. Building the adapter does not read; an invalid id still
 * returns before that.
 */
function cashbackReads(
  offerModel: Pick<Model<Offer>, 'exists'> | OfferCashbackAllowedPort,
): OfferCashbackAllowedPort {
  return offerModel instanceof OfferCashbackAllowedPort
    ? offerModel
    : new MongoOfferCashbackAllowedAdapter(offerModel as Model<Offer>);
}

/**
 * #2874 / #3118: whether the partner lets us run cashback on a programme.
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
 * #3112: "Partner allows cashback" has no default when a programme goes live.
 * Every new partner-sync row is born `cashback_allowed: null` (nobody has
 * answered yet) together with `status: 'pending_review'` and `disabled: true`,
 * so it is never served. The admin API refuses to approve or switch a
 * programme on until an admin answers Yes or No
 * (`assertCashbackAllowedAnswered`). Serving is deliberately unchanged: the
 * clause below and its in-memory twin treat only `false` as disallowed, so a
 * live programme from before the question (missing field) keeps working for
 * customers exactly as before. The admin answers on the brand page; the
 * runbook's mongosh command (docs/runbooks/cashback-allowed-flag.md) still
 * works for the owner.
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
 * The code this check answers with; the owned mint's own refusal stays
 * PROVIDER_PROGRAM_UNAVAILABLE. Server side only (#3118).
 */
const CASHBACK_NOT_ALLOWED = 'CASHBACK_NOT_ALLOWED';

/**
 * #3118: "Partner allows cashback: No" also stops links made before the flag
 * was set. Four paths handed those links back without reading the flag:
 * 1. the cached and legacy links `createAffiliateForUser` returns to
 *    create-affiliate and create-affiliate-ai (including the row a Shop Now
 *    tap or a GoGoTrack activation wrote);
 * 2. GoGoTrack's stored activation, for a repeated detection event;
 * 3. a manual link that wraps an Involve programme through `provider_offer_id`;
 * 4. the Shop Now status poll, which reads the cached link through
 *    `readCachedAffiliateForUser`.
 * Each now calls its check before it reads the cache or the stored row. Paths
 * 1, 2 and 4 call `assertInvolveCardAllowsCashback`, which applies this
 * function to the card's own id and to every programme the card wraps (#3118
 * follow-up). Path 3 calls `assertInvolveWrappedProgrammeAllowsCashback`, which
 * also matches the programme's `provider_offer_id`.
 *
 * The rule: any Involve row for the programme that records "No" refuses it,
 * even when a second row for the same offer id says otherwise. The flag
 * records the partner's terms for the programme, so one "No" is enough. That
 * is stricter than the owned mint's live lookup, which a second unflagged row
 * would satisfy. Missing, `null` and `true` stay allowed, as
 * `CASHBACK_ALLOWED_CLAUSE` reads them. Other networks' rows never count.
 *
 * The 422 and its message are the owned mint's, so clients see what they see
 * for a refused programme today. The code stays server side: tap records and
 * the 06:00 ops report read it to tell a flag refusal from a partner outage.
 */
export async function assertInvolveProgrammeAllowsCashback(
  offerModel: Pick<Model<Offer>, 'exists'> | OfferCashbackAllowedPort,
  offerId: number,
): Promise<void> {
  if (await cashbackReads(offerModel).existsFlaggedInvolveProgramme(offerId)) {
    throw cashbackNotAllowedRefusal();
  }
}

/**
 * #3118 follow-up (fresh review of #4346, 28 Oct 2026): the check before an
 * Involve card's link is handed out or minted. An in-place relinked card
 * keeps its catalogue `offer_id` and mints the programme stored in its
 * `provider_offer_id` (`liveInvolveGenerateIds`,
 * involve-tracking-identity-relink.ts), so the partner's "No" can sit on that
 * wrapped programme's own row while the card's row says nothing. The card is
 * refused when its own id is flagged, or when any programme that one of its
 * Involve rows (source `involve` or no source) wraps is flagged under that
 * programme's own offer id. Both reads use the offer_id indexes.
 * `provider_offer_id` has no index yet, so rows that wrap the card's
 * programme are not read on this hot path; the manual-link and backup checks
 * read them.
 */
export async function assertInvolveCardAllowsCashback(
  offerModel:
    Pick<Model<Offer>, 'exists' | 'distinct'> | OfferCashbackAllowedPort,
  offerId: number,
): Promise<void> {
  await assertInvolveProgrammeAllowsCashback(offerModel, offerId);
  const wrapped =
    await cashbackReads(offerModel).distinctInvolveProviderOfferIds(offerId);
  const programmeIds = wrappedProgrammeIds(wrapped, offerId);
  if (programmeIds.length > 0) {
    await Promise.all(
      programmeIds.map((programmeId) =>
        assertInvolveProgrammeAllowsCashback(offerModel, programmeId),
      ),
    );
  }
}

/**
 * The programme ids a card's rows wrap, read the way `liveInvolveGenerateIds`
 * reads `provider_offer_id` (a positive whole number; a numeric string
 * counts), without the card's own id and without repeats.
 */
function wrappedProgrammeIds(
  values: readonly unknown[],
  offerId: number,
): number[] {
  const ids = new Set<number>();
  for (const value of values) {
    const id = typeof value === 'number' ? value : Number(value);
    if (Number.isSafeInteger(id) && id > 0 && id !== offerId) ids.add(id);
  }
  return [...ids];
}

/**
 * Whether any Involve row (source `involve` or no source) says "Partner
 * allows cashback: No" for the programme, under its offer id or as the
 * programme a relinked row wraps (`provider_offer_id`). One query. The
 * manual-link check and the in-mint relink read it (#3118).
 */
export async function involveProgrammeForbidsCashback(
  offerModel: Pick<Model<Offer>, 'exists'> | OfferCashbackAllowedPort,
  programmeId: number,
): Promise<boolean> {
  return cashbackReads(offerModel).existsInvolveProgrammeForbidden(programmeId);
}

/**
 * #3118: the manual-link check. A manual link wraps a live Involve programme by
 * `provider_offer_id`. An in-place relinked Involve row keeps its catalogue
 * `offer_id` and stores the live programme in `provider_offer_id`
 * (involve-tracking-identity-relink.ts), so the "No" can sit under either id.
 * One query matches both ids. The rows that count are the guard's: Involve or
 * no-source rows that say No.
 */
export async function assertInvolveWrappedProgrammeAllowsCashback(
  offerModel: Pick<Model<Offer>, 'exists'> | OfferCashbackAllowedPort,
  providerOfferId: number,
): Promise<void> {
  if (await involveProgrammeForbidsCashback(offerModel, providerOfferId)) {
    throw cashbackNotAllowedRefusal();
  }
}

/**
 * #3118 item 5: whether the programme a conversion names is marked "Partner
 * allows cashback: No", read on the conversion's own network. Involve counts
 * its rows with source `involve` or no source (legacy rows), as
 * `assertInvolveProgrammeAllowsCashback` does; another network counts only its
 * own rows. Only the programme's own rows count: a No on a relinked card
 * (`provider_offer_id`) does not, so an order is held exactly where the
 * programme itself is refused. One read on the `{ source, offer_id }` index.
 * An id that is not a positive whole number names no programme and reads
 * nothing. A failed read rejects, so the ingest writes nothing.
 */
export async function programmeForbidsCashbackFor(
  offerModel: Pick<Model<Offer>, 'exists'>,
  source: OfferSource,
  offerId: unknown,
): Promise<boolean> {
  const id =
    typeof offerId === 'number'
      ? offerId
      : typeof offerId === 'string' && offerId.trim() !== ''
        ? Number(offerId)
        : Number.NaN;
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  return cashbackReads(offerModel).existsProgrammeForbiddenForSource(
    source,
    id,
  );
}

/** The 422 every path answers with for a flagged programme (#2874, #3118). */
function cashbackNotAllowedRefusal(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    statusCode: 422,
    code: CASHBACK_NOT_ALLOWED,
    message:
      'This cashback program is not available right now. Please try another shop.',
  });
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

/** Error code the admin reads when a go-live write sends a different answer. */
export const CASHBACK_ALLOWED_ALREADY_ANSWERED =
  'CASHBACK_ALLOWED_ALREADY_ANSWERED';

/**
 * #3112: the answer a go-live write (approve, managed attach) may save.
 *
 * Those writes can record "Partner allows cashback" only while it is
 * unanswered (`null` or missing). Approving is an approver action, while
 * changing a stored Yes/No is a brand page edit (Super Admin), so approve must
 * never become a way to flip the #2874 guard, e.g. to switch a programme
 * stored No back to Yes.
 *
 * Returns the answer to save, or `undefined` when there is nothing to save
 * (no answer sent, or the same answer is already stored). Throws 409
 * `CASHBACK_ALLOWED_ALREADY_ANSWERED` when a different Yes/No is stored.
 * Callers that save the answer must also make the write match only a row that
 * is still unanswered (`{ cashback_allowed: null }`), so an answer saved
 * between their read and their write is never overwritten.
 */
export function cashbackAllowedAnswerToSave(
  stored: unknown,
  sent: unknown,
): boolean | undefined {
  if (!isCashbackAllowedAnswered(sent)) return undefined;
  if (!isCashbackAllowedAnswered(stored)) return sent;
  if (stored === sent) return undefined;
  throw cashbackAllowedAlreadyAnsweredConflict();
}

/** The 409 for a go-live write whose answer differs from the stored one. */
export function cashbackAllowedAlreadyAnsweredConflict(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: CASHBACK_ALLOWED_ALREADY_ANSWERED,
    message:
      'Change "Partner allows cashback" on the brand page. Approving or attaching cannot change an answer that is already saved.',
  });
}

export type CashbackRestrictedProgramme = {
  source: string;
  offer_id: number;
  label: string;
  evidence: string;
  /**
   * `true` when someone checked the partner's live offer page (or has the
   * partner's written answer). `false` when the restriction was only read from
   * copied description text and still needs that check (#3118).
   */
  confirmed: boolean;
};

/**
 * Programmes known or reported to forbid cashback. The code does not act on
 * this list: the guard reads `cashback_allowed` on the row, and the owner sets
 * it. `audit:cashback-disallowed-offers` reads this list to show which of them
 * are still unflagged or still live.
 */
export const KNOWN_CASHBACK_DISALLOWED_PROGRAMMES: ReadonlyArray<CashbackRestrictedProgramme> =
  [
    {
      source: 'involve',
      offer_id: 5030,
      label: 'Shopee TH - KOL',
      evidence:
        'Involve account, 26 Sep 2026: promotion method Social Media only, cashback not allowed (#2874).',
      confirmed: true,
    },
    {
      source: 'involve',
      offer_id: 4648,
      label: 'Lazada TH',
      evidence:
        'Involve offer text, 2 Oct 2026: Cashback and Incentivised traffic / Loyalty prohibited (#3118).',
      confirmed: false,
    },
    {
      source: 'involve',
      offer_id: 1732,
      label: 'KTC Credit Card',
      evidence:
        'Involve offer text, 2 Oct 2026: Cashback and Incentivised traffic / Loyalty prohibited (#3118).',
      confirmed: false,
    },
    {
      source: 'involve',
      offer_id: 4406,
      label: 'KTC P BERM Car for Cash',
      evidence:
        'Involve offer text, 2 Oct 2026: Cashback and Incentivised traffic / Loyalty prohibited (#3118).',
      confirmed: false,
    },
    {
      source: 'involve',
      offer_id: 4635,
      label: 'Kiwi',
      evidence:
        'Involve offer text, 2 Oct 2026: Incentivised traffic / Loyalty prohibited (#3118).',
      confirmed: false,
    },
    {
      source: 'involve',
      offer_id: 3337,
      label: 'B2S',
      evidence:
        'Involve offer text, 2 Oct 2026: Incentivised traffic / Loyalty prohibited (#3118).',
      confirmed: false,
    },
  ];
