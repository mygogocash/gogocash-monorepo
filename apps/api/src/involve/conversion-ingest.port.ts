import type { Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CashbackLockStage } from 'src/withdraw/cashback-lock';
import type { PartnerReversalVerdict } from 'src/withdraw/partner-reversal-line';
import type { PurchaseTermsOutcome } from 'src/withdraw/purchase-terms-snapshot';
import type { UpsizeSnapshotOutcome } from 'src/withdraw/upsize-max-cap-snapshot';

import type { LegacyHoldKeep } from './hold-keep-record';

/**
 * The conversion ingest's reads and stamps, as a port of the data-access
 * layer: the catalogue and mint-evidence reads (#6466 Part 4), the reads of
 * the conversion rows it has stored (#6466 Part 5), the partner-state stamps
 * it writes on them (#6466 Part 6), the activation and compensation reads
 * (#6466 Part 7), and the helper-wrapped writes and the legacy whole-row
 * upsert in their forms without a session (#6466 Part 9).
 * `ConversionIngestService` reads the offer catalogue (`offers`), the member's
 * tracking links (`deeplinks`), the stored conversions (`conversions`), the
 * GoGoTrack activations (`gogosense_activation_events`) and the members'
 * compensations (`walletadjustments`) through it, and stamps the stored
 * conversions through it, and `MongoConversionIngestAdapter` is the MongoDB
 * side. Every adapter runs `conversion-ingest.port.contract.ts`.
 *
 * All five collections belong to other modules (the offer catalogue, the
 * Involve mint, the withdraw module's conversions, GoGoTrack and the admin
 * wallets). Under the 18 Nov 2026 rule (#6402 question 2, option A) the ingest
 * reads them in its own adapter, with the queries it sent before.
 *
 * Every method is one read. The judgement stays in the service: which lookup
 * wins when several could answer, what an unusable catalogue id means, how a
 * stored creation time becomes a date, and what a stored row means for a hold,
 * a release or an attach. A store failure throws: no method answers null,
 * false, zero or an empty list for a database that is down.
 *
 * The catalogue and mint-evidence reads return no store type. A link id
 * crosses as the text of the id. A member id comes in as text, and the adapter
 * turns it into the store's own kind where it filters on it, so text that is
 * not a store id rejects before any read. A catalogue field or a creation time
 * crosses with the value it was stored with. A field with no value (missing,
 * or stored as null) comes back absent or null, and the service reads the two
 * the same way: a merchant id with no value is 0, a catalogue id with no value
 * is not usable, and a creation time with no value judges nothing. No other
 * field comes back.
 *
 * The conversion reads answer a stored row as the store holds it, with no copy
 * and no conversion (`StoredConversionRow`): the row's ids (`_id`, `user_id`,
 * `activation_event_id`) stay the store's own id kind, dates stay dates and
 * `raw` is the partner's payload as stored, because the hold, release and
 * attach code reads those values as stored. A read that selects fields answers
 * those fields and the row's `_id`, and no other. A nested `raw` member is
 * selected by its path: `raw` then holds only the selected members, as an
 * empty object when the row's `raw` holds none of them, and is absent when the
 * row has none. A field the row lacks is absent. A read that selects nothing
 * answers every field the row has.
 *
 * A conversion id comes in as the caller holds it: the number the postback and
 * pull paths carry, or the numeric text the admin paths carry. The adapter
 * hands it to the store unchanged and the store reads it as a number, so
 * numeric text finds the row a number does, and text that is not numeric
 * rejects. A conversion id is not unique across networks, so a read that
 * names no network may find several rows; which one answers is not promised.
 *
 * Each stamp (Part 6) is one update of one stored row: it sets the fields it
 * names on one row its rule finds, and nothing else of that row moves but the
 * store's own last-written time (`updatedAt`), which the store may set. A row
 * its rule does not find is left exactly as it was. When several rows
 * qualify, one is written, and which one is not promised. A stamp answers
 * nothing, whether or not it found a row, as the service never read the
 * answer; a store failure throws. The times come in from the caller: the
 * store does not read a clock of its own for them.
 *
 * The activation reads (Part 7) answer an activation as the store holds it,
 * every field it has, with no copy and no conversion (`StoredActivationRow`),
 * as the conversion reads do: the attach code reads its member, source, expiry
 * and catalogue policy as stored. An activation id and a member id come in as
 * text. The activation id becomes the store's own id kind in the adapter, so
 * text that is not a store id rejects before any read; an activation's member
 * is stored as text, and the member id is matched as the text it is. The time
 * a live receipt is judged against comes in from the caller, as for the
 * stamps. The compensation read (Part 7) answers the compensation's id as text
 * and its creation time as stored (`OrderCompensation`), and no other field;
 * its member id is the text of a store id, made the store's own id kind in the
 * adapter, so other text rejects before any read.
 *
 * The helper-wrapped writes (Part 9) are the money writes the ingest made by
 * handing its models to the shared rules under `withdraw/`: the upsize Max cap
 * decision, the purchase-time terms, the Shopee shop, the cashback lock and
 * the partner-reversal take-back line. Each method runs that rule, unchanged,
 * on the port's own stores, with no session: the forms that take a session
 * (the write fence's transaction) are not on this port. The rule's judgement
 * stays the rule's; the port promises only that it runs on these stores, and
 * the service keeps every guard, log line and fallback around the call. The
 * whole-row upsert (Part 9) is the write an ingest with no conversion
 * lifecycle makes, kept as found: it relies on whatever unique index the
 * environment holds on `conversion_id` (#6466 Plan). Each write answers what
 * its rule answers; a store failure throws, except where a method says
 * otherwise (the cashback lock, which logs and swallows one unless told to
 * let it escape). The payloads come in as the caller holds them, a member id
 * included, and the times a rule judges by (`firstStoredFrom`, `enforceFrom`)
 * come in from the caller.
 *
 * The Keep writes (Part 10) record an admin's decision to keep an open hold
 * (`recordHoldKeep`) and a later change of its note (`recordHoldKeepNote`).
 * Each is one guarded update of one stored row, and answers whether a row
 * matched its guard; a row its guard does not find is left exactly as it was.
 * Each runs inside the caller's transaction when it is handed a token (from
 * `TransactionPort.run`, or from `mongoTokenFor` on a transaction the caller
 * opened), so the write commits and aborts with it. With no token it writes on
 * its own, committed when the call answers. `idleSession` is a bridge for the
 * callers that still hand `ConversionIngestService` a MongoDB session (admin
 * money operations, #6405): a session with no open transaction, which the
 * MongoDB adapter sends the write on. A store with no such session writes as
 * with no token. The times come in from the caller.
 */

/** The two log levels the cashback lock writes its lines at; the caller's logger is passed through. */
export type CashbackLockLogger = Pick<Logger, 'log' | 'warn'>;

/** What the Shopee shop stamp did: not an Involve Shopee TH order or no readable shop, wrote the shop, or found it written. */
export type ProviderShopOutcome = 'skipped' | 'stamped' | 'already_set';

/**
 * The partner notice a reversal is judged for: the lifecycle adapter of the
 * write (an operator write is only ever refused, never lined), whether the
 * read is authoritative (only the partner pull restores a take-back), and the
 * partner's own status word before the paid fold, when the feed sent one.
 */
export type PartnerReversalNotice = {
  adapter?: string;
  authoritative: boolean;
  partnerWord?: string;
};

/**
 * A conversion row as the store holds it, or the fields a read selected from
 * it and the row's `_id`. `conversions` rows are written by several modules, so
 * the row is not typed here: the caller reads the fields it needs.
 */
export type StoredConversionRow = Record<string, unknown>;

/**
 * A GoGoTrack activation as the store holds it, every field it has (#6466 Part
 * 7). Activations are written by GoGoTrack, so the row is not typed here: the
 * caller reads the fields it needs.
 */
export type StoredActivationRow = Record<string, unknown>;

/**
 * A member's compensation for an order (#6466 Part 7): its id, as text, and
 * its creation time as stored, a date or whatever a legacy row holds. The
 * creation time is absent or null when the row has none.
 */
export type OrderCompensation = { _id: string; createdAt?: unknown };

/** The release record a reviewed release stamps on a conversion's `raw`: when, who, from which status and the reviewer's note. */
export const RELEASE_RECORD_FIELDS = [
  'released_at',
  'released_by',
  'released_from_status',
  'release_note',
] as const;

/**
 * A reviewed release's refusal, as `stampReleaseRefusal` records it on the
 * stored row: when the release was refused, why, and the reviewer who asked
 * for it.
 */
export type ReleaseRefusalStamp = {
  at: Date;
  reason: string;
  by: string;
};

/** A first Keep of an open hold (#2889, #5218): who kept it, why, and when. */
export type HoldKeepWrite = { keptBy: string; note: string; now: Date };

/**
 * A change of a Keep's note (#5218 round 3): the new note, who changed it and
 * when, the `hold_keep.version` the caller read with the row (0 before any
 * change), and the first Keep of a row kept before the record existed, read
 * from its stamp in `raw` (null for a row that has the record).
 */
export type HoldKeepNoteWrite = {
  by: string;
  note: string;
  now: Date;
  version: number;
  legacy: LegacyHoldKeep | null;
};

/** The networks a member's tracking link (a mint) is counted for. */
export const MINT_NETWORKS = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
] as const;

export type MintNetwork = (typeof MINT_NETWORKS)[number];

/** Whether the ingest counts tracking links for `source`. */
export function isMintNetwork(source: string): source is MintNetwork {
  return (MINT_NETWORKS as readonly string[]).includes(source);
}

/** The merchant id of a catalogue row, as stored. Absent or null when it has none. */
export type CatalogueMerchant = { merchant_id?: number | null };

/** A catalogue row's own offer id and merchant id, as stored. Absent or null when it has none. */
export type CatalogueIdentity = {
  offer_id?: number | null;
  merchant_id?: number | null;
};

/** The offer and merchant a tracking link was issued under. */
export type MintIdentity = { offer_id: number; merchant_id: number };

/**
 * The creation time of a member's earliest tracking link, as stored: a date,
 * or whatever a legacy row holds. Absent or null when the link has none.
 */
export type FirstMint = { createdAt?: unknown };

export abstract class ConversionIngestPort {
  /**
   * The merchant id of the catalogue row whose `offer_id` is `offerId` and
   * whose `source` is `involve`. Null when no row qualifies: a row of another
   * source, one with no source and one whose source is null are absent. A row
   * that qualifies but has no merchant id is still a found row: it answers a
   * row whose merchant id is absent or null. When several rows qualify, which
   * one answers is not promised.
   */
  abstract involveOfferMerchant(
    offerId: number,
  ): Promise<CatalogueMerchant | null>;

  /**
   * The merchant id of an Involve catalogue row that Involve retargeted: a
   * row whose `source` is `involve` and whose partner offer id
   * (`provider_offer_id`) or partner merchant id (`provider_merchant_id`) is
   * `partnerId`. A row with no source, or a null one, is absent here, and so
   * is a row whose own `offer_id` is `partnerId` and neither partner id is.
   * Null, and a found row with no merchant id, mean what they mean for
   * `involveOfferMerchant`.
   */
  abstract relinkedInvolveOfferMerchant(
    partnerId: number,
  ): Promise<CatalogueMerchant | null>;

  /**
   * The merchant id of a legacy catalogue row: one whose `offer_id` is
   * `offerId` and that has no `source` field at all. A row whose source is
   * null has the field and is absent, and so is a row of any source. Null,
   * and a found row with no merchant id, mean what they mean for
   * `involveOfferMerchant`.
   */
  abstract legacyOfferMerchant(
    offerId: number,
  ): Promise<CatalogueMerchant | null>;

  /**
   * Whether a manual catalogue row binds a partner's offer: a row whose
   * `source` is `manual` and whose `provider_offer_id` is `providerOfferId`,
   * and, when `providerMerchantId` is not null, whose `provider_merchant_id`
   * is `providerMerchantId`. With null, the row's partner merchant id is not
   * read, so a row with any partner merchant id, or none, binds.
   */
  abstract hasManualProviderBinding(
    providerOfferId: number,
    providerMerchantId: number | null,
  ): Promise<boolean>;

  /**
   * The catalogue identity of the card Involve relinked `partnerId` to: the
   * `offer_id` and `merchant_id` of a row whose `source` is `involve`, null or
   * missing, and whose `provider_offer_id` or `provider_merchant_id` is
   * `partnerId`. A row of another source is absent. Null when no row
   * qualifies. When several qualify, which one answers is not promised.
   */
  abstract relinkedInvolveCatalogueIdentity(
    partnerId: number,
  ): Promise<CatalogueIdentity | null>;

  /**
   * Whether `memberId` holds a tracking link issued under `identity` on
   * `network`: a link whose `user_id` is the member, whose `offer_id` and
   * `merchant_id` are the identity's, and whose `source` counts for the
   * network. For `involve`, a link whose source is `involve` or
   * `involve_xtra_click`, or that has no source field, counts; a source
   * stored as null does not. For another network, only a link whose source
   * is that network counts. `memberId` is the text of a store id; other text
   * rejects before any read.
   */
  abstract hasMint(
    memberId: string,
    network: MintNetwork,
    identity: MintIdentity,
  ): Promise<boolean>;

  /**
   * The member's earliest tracking link of those `hasMint` counts for the
   * same arguments, by `createdAt`, oldest first: its `createdAt` as stored.
   * A link with no `createdAt` comes before every link that has one, and
   * answers a row whose `createdAt` is absent or null. Null when the member
   * has no such link.
   */
  abstract firstMint(
    memberId: string,
    network: MintNetwork,
    identity: MintIdentity,
  ): Promise<FirstMint | null>;

  /**
   * The ids, as text, of every tracking link of the member that `hasMint`
   * counts on `network` for any one of `identities`. A link must match an
   * identity's offer id and merchant id together: an offer id from one
   * identity with a merchant id from another does not match. Each link comes
   * once, in no promised order. `identities` holds at least one identity.
   */
  abstract mintIds(
    memberId: string,
    network: MintNetwork,
    identities: readonly MintIdentity[],
  ): Promise<string[]>;

  /**
   * The stored row of a network order (Optimise, AccessTrade or Impact), cut
   * down to its `conversion_id`: a row whose `conversion_id` is any one of
   * `candidateIds`, whose `source` is `source` and whose
   * `provider_conversion_id` is `providerConversionId`. Answers `_id` and
   * `conversion_id` and no other field. Null when no row qualifies: a row of
   * another source, a row with no source or a null one, a row under another
   * partner order id and a row under another conversion id are all absent.
   * `candidateIds` holds the id the order derives to and, for a network whose
   * rows were stored under a 31-bit id before #3110, that older id as well; a
   * row stored under any one of them is found, and one stored under an id
   * that is not listed is not. When several rows qualify, which one answers
   * is not promised.
   */
  abstract networkOrderRow(
    source: string,
    providerConversionId: string,
    candidateIds: readonly number[],
  ): Promise<StoredConversionRow | null>;

  /**
   * The stored row a postback or an authoritative pull would update, as far
   * as the postback's trust checks need it: a row whose `conversion_id` is
   * `conversionId` and whose source is `source`. For `involve`, a row whose
   * source is `involve`, null or missing counts (legacy rows may have no
   * source); for any other network only a row whose source is that network
   * counts, and a row with no source or a null one is absent. When
   * `providerConversionId` is not null, the row's `provider_conversion_id`
   * must be it as well, and the empty text is a value like any other; null
   * leaves the partner order id out of the match. Answers `_id` and these
   * fields: `conversion_status`, `flag_reason`, `user_id`, `aff_sub1`, the
   * release receipt (`hold_release`) and the keep record (`hold_keep`), the
   * programme and cap-currency hold times, the members of `raw` that carry the
   * keep time, the release record, the compensation id and its time, and the
   * order fields the order-number key builder reads
   * (`ORDER_NUMBER_KEY_FIELDS`). When several rows qualify, which one answers
   * is not promised.
   */
  abstract postbackPredecessor(
    conversionId: unknown,
    source: string,
    providerConversionId: string | null,
  ): Promise<StoredConversionRow | null>;

  /**
   * The pinned-rate view of the stored row for `conversionId`, whatever its
   * source: `_id` and `ingest_fx_rate`, `original_currency`,
   * `ingest_fx_pending`, `flagged`, `flag_reason`, `payout`, `sale_amount`,
   * `base_payout` and `bonus_payout`, and no other field. Null when no row
   * carries the id. When several rows carry it, which one answers is not
   * promised.
   */
  abstract pinnedFxRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null>;

  /**
   * The attribution a manual-offer order was stored with: the row whose
   * `conversion_id` is `conversionId` and whose source is `involve` or that
   * has no `source` field at all. A row whose source is null has the field,
   * so it is absent here, and so is a row of any other source. Answers `_id`
   * and `offer_id`, `merchant_id`, `user_id`, `aff_sub1`,
   * `activation_event_id`, `attribution_source` and the catalogue policy the
   * order was stored under (`catalog_offer_id`, `catalog_offer_source`,
   * `catalog_max_cap`, `catalog_currency` and `catalog_policy_version`), and
   * no other field. Null when no row qualifies. When several rows qualify,
   * which one answers is not promised.
   */
  abstract manualAttributionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null>;

  /**
   * The whole stored row for `conversionId`, whatever its source (a row of
   * any network, one with no source and one whose source is null all count),
   * with every field it has. Null when no row carries the id. A conversion id
   * is not unique across networks: when several rows carry it, which one
   * answers is not promised.
   */
  abstract conversionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null>;

  /**
   * The whole stored Involve row for `conversionId`: a row whose source is
   * `involve`, null or missing (legacy rows may have no source), with every
   * field it has. A row of another network is absent. Null when no row
   * qualifies. When several rows qualify (an `involve` row and a legacy row
   * may share a conversion id), which one answers is not promised.
   */
  abstract involveConversionRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null>;

  /**
   * How many stored rows carry `conversionId`, whatever their source: 0 when
   * none does, and every row counts, a row with no source and one whose
   * source is null included. A row under another conversion id does not.
   */
  abstract conversionRowCount(conversionId: unknown): Promise<number>;

  /**
   * The stored claim-attach of an Involve conversion: the row whose
   * `conversion_id` is `conversionId` and whose source is `involve`, null or
   * missing. A row of another network is absent. Answers `_id`,
   * `attribution_source`, `user_id` and the members of `raw` that carry the
   * claim-attach record (`CLAIM_ATTACH_RAW_FIELDS`), and no other field. Null
   * when no row qualifies. When several rows qualify, which one answers is not
   * promised.
   */
  abstract claimAttachRow(
    conversionId: unknown,
  ): Promise<StoredConversionRow | null>;

  /**
   * #3484: the partner's own status word, on a stored row: sets
   * `partner_status` to `word` on a row whose `conversion_id` is
   * `conversionId`, whose source counts for `network`, whose
   * `conversion_status` is not `quarantined` and whose `partner_status` is not
   * `word` already. For `involve`, a row whose source is `involve`, null or
   * missing counts; for any other network only a row whose source is that
   * network counts, and a row with no source or a null one does not. A row
   * with no status, or a null one, is not held, so it takes the word; a row
   * with no word, a null one or another word takes it too. A held row, and a
   * row that already holds the word, are left as they were.
   */
  abstract stampPartnerStatus(
    conversionId: unknown,
    network: string,
    word: string,
  ): Promise<void>;

  /**
   * #3484: when Involve's word first read `paid`: sets `partner_paid_at` to
   * `at` on a row whose `conversion_id` is `conversionId`, whose source is
   * `involve`, null or missing (no other network's row counts), whose
   * `conversion_status` is not `quarantined` and whose `partner_paid_at` has
   * no value (it is missing or null). A stored time is never moved, and a held
   * row is left as it was.
   */
  abstract stampPartnerPaidTime(conversionId: unknown, at: Date): Promise<void>;

  /**
   * #3107 D3: when a partner ingest first moved a row into approved: sets
   * `partner_approved_at` to `at` on a row whose `conversion_id` is
   * `conversionId`, whose source counts for `network` (as for
   * `stampPartnerStatus`), whose `conversion_status` is a stored spelling of
   * approved (`approved`, or the legacy `paid`) and whose
   * `partner_approved_at` has no value (it is missing or null). When
   * `createdFrom` is not null, the row's `createdAt` must also be a date at or
   * after it: a row created before it, and a row whose creation time is
   * missing, null or not a date, are left as they were. A stored time is never
   * moved.
   */
  abstract stampApprovedTime(
    conversionId: unknown,
    network: string,
    at: Date,
    createdFrom: Date | null,
  ): Promise<void>;

  /**
   * #1874: a reviewed release's refusal, on the stored row: sets
   * `raw.release_refused_at` (the ISO text of `refusal.at`),
   * `raw.release_refused_reason` and `raw.release_refused_by` on a row whose
   * `conversion_id` is `conversionId`, whatever its source and its status.
   * Nothing else guards it: a row with an earlier refusal takes the new one.
   * Every other member of `raw` and every other field stay as they were, and a
   * row with no `raw` gains one that holds the three.
   */
  abstract stampReleaseRefusal(
    conversionId: unknown,
    refusal: ReleaseRefusalStamp,
  ): Promise<void>;

  /**
   * #3114: the member's earliest compensation for any one of the orders
   * `orderNumberKeys` names: a wallet adjustment whose `user_id` is
   * `memberId`, whose `type` is `credit`, whose `reward_kind` is
   * `compensation` and whose `compensation_order.order_number_key` is one of
   * the keys. Oldest first by `createdAt`: a row with no creation time, or a
   * null one, comes before every row that has one, and when several share the
   * earliest time, which one answers is not promised. Answers the row's id as
   * text and its `createdAt` as stored, and no other field. Null when no row
   * qualifies. `memberId` is the text of a store id; other text rejects before
   * any read. `orderNumberKeys` holds at least one key.
   */
  abstract orderCompensation(
    memberId: string,
    orderNumberKeys: readonly string[],
  ): Promise<OrderCompensation | null>;

  /**
   * A live manual-offer receipt of the member: the activation whose `_id` is
   * `activationId`, whose `user_id` is `memberId`, whose `source` is the
   * manual-offer source (`MANUAL_OFFER_ACTIVATION_SOURCE`), whose
   * `provider_offer_id` is `providerOfferId` and whose `expires_at` is a date
   * after `now`. A receipt that expires at `now` or before, or whose expiry is
   * missing, null or not a date, is absent. Answers the whole stored row. Null
   * when no row qualifies. `activationId` is the text of a store id; other
   * text rejects before any read.
   */
  abstract ownedManualOfferActivation(
    activationId: string,
    memberId: string,
    providerOfferId: number,
    now: Date,
  ): Promise<StoredActivationRow | null>;

  /**
   * The activation whose `_id` is `activationId`, whatever its member, source
   * or expiry: the whole stored row, or null when no row carries the id.
   * `activationId` is the text of a store id; other text rejects before any
   * read.
   */
  abstract activationEvent(
    activationId: string,
  ): Promise<StoredActivationRow | null>;

  /**
   * The whole-row write of an ingest that runs with no conversion lifecycle
   * (#6466 Part 9, the legacy path): sets every field of `row` on the stored
   * row whose `conversion_id` is `conversionId`, whatever its source (the
   * filter names the id alone), and stores a new row holding them when no row
   * carries the id. A field of the stored row that `row` does not name stays
   * as it was. The store may set its own creation and last-written times, and
   * fill the declared defaults of the fields `row` does not name on a new row.
   * When several rows carry the id, one is written, and which one is not
   * promised. Nothing else guards it: it relies on whatever unique index the
   * environment holds on `conversion_id` (#6466 Plan: kept as found). With
   * that index, two writes of one new id at once leave one row, and a write
   * that loses the race may reject with the store's duplicate-key error,
   * which is not caught. It answers nothing; a store failure throws.
   */
  abstract upsertLegacyConversion(
    conversionId: unknown,
    row: StoredConversionRow,
  ): Promise<void>;

  /**
   * #2845: the upsize Max cap decision on the stored purchase `conversion`
   * was written to, once (`stampUpsizeMaxCapSnapshot`, run unchanged). The
   * stored purchase is the row the lifecycle writer addresses: for Involve the
   * row whose `conversion_id` is the payload's, otherwise the row of the
   * payload's source, partner account and partner order id. Null
   * `enforceFrom` is the cap not enforced: nothing is read or written, and it
   * answers `disabled`. Otherwise it answers `missing` for no row,
   * `already_decided` for a row that holds a decision, `manual` for a manual
   * link purchase, `offer_missing` when the purchase's offer is not in the
   * catalogue, and `stamped` when it wrote the decision:
   * `upsize_window_matched`, the upsize cap (`upsize_max_cap_snapshot`) when
   * the purchase is in the window, and the time (`upsize_snapshot_at`). The
   * write is guarded on the row holding no decision, so of two stamps at once
   * one writes. A store failure throws.
   */
  abstract stampUpsizeSnapshot(
    conversion: StoredConversionRow,
    enforceFrom: Date | null,
  ): Promise<UpsizeSnapshotOutcome>;

  /**
   * #3106: the brand terms in force on a new purchase, saved once on the
   * stored purchase `conversion` was written to, found as for
   * `stampUpsizeSnapshot` (`stampPurchaseTermsSnapshot`, run unchanged). Only
   * a row first stored at or after `firstStoredFrom` is a new purchase
   * (`not_new` otherwise). It answers `missing` for no row,
   * `already_decided` for a row with saved terms, `fee_exempt` for a payout
   * GoGoCash minted, `fee_missing` with no Fee Structure, `offer_missing`
   * when the purchase's offer is not in the catalogue, `cap_unresolved` for a
   * manual purchase whose click-time policy is unresolved, and `stamped` when
   * it wrote the terms (`terms_fee_percent`, `terms_max_cap`,
   * `terms_member_rate` and `terms_snapshot_at`). While
   * BRAND_TERMS_HISTORY_FROM covers the purchase, a brand-terms save that
   * took effect after it replaces the live values with the ones it replaced;
   * a history read that fails is reported once through `warn`, and the live
   * terms are saved. The write is guarded on the row holding no terms, so of
   * two stamps at once one writes. A store failure throws.
   */
  abstract stampPurchaseTerms(
    conversion: StoredConversionRow,
    firstStoredFrom: Date,
    warn: (message: string) => void,
  ): Promise<PurchaseTermsOutcome>;

  /**
   * #2835: Shopee's shop on an Involve Shopee TH order, once
   * (`stampProviderShop`, run unchanged): for a payload of that programme
   * whose `adv_sub5` reads as a shop, sets the shop fields
   * (`PROVIDER_SHOP_FIELDS`: the shop's id and type and, for a known
   * attribution word, whether the order was bought in that shop) on a row
   * whose `conversion_id` is the payload's, whose source is `involve`, null
   * or missing, and whose shop id is null or missing. The write leaves the
   * row's last-written time as it was. It answers `skipped`, with nothing read or written, for any other
   * payload, `stamped` when it wrote a row, and `already_set` when no row
   * qualified. A store failure throws.
   */
  abstract stampProviderShop(
    conversion: StoredConversionRow,
  ): Promise<ProviderShopOutcome>;

  /**
   * #3106: the member cashback of the stored order `conversion` addresses
   * (found as for `stampUpsizeSnapshot`), locked once if it is Confirmed
   * (`lockConfirmedCashbackAndLog`, run unchanged). Off while
   * CASHBACK_LOCK_ENABLED is not `1`: nothing is read, written or logged.
   * An order that is Confirmed, has saved terms, no lock and a payout above
   * 0 gets `locked_cashback`, `locked_payout` and `locked_at`, guarded on the
   * lock still absent and on the payout and status it read, so of two locks
   * at once one writes. A lock writes `cashback_locked conversion_id=<id>
   * stage=<stage>` to `logger.log`; a payout of 0 is logged at `log`, and a
   * raced write, an unreadable payout or an unreadable Fee Structure limit at
   * `warn` (`cashback_not_locked ... reason=<why>`). It answers nothing. A
   * store failure is warned on `logger` as `cashback_lock_failed` and
   * swallowed, unless `failClosed`, when it escapes unlogged.
   */
  abstract lockConfirmedCashback(
    conversion: StoredConversionRow,
    stage: CashbackLockStage,
    logger: CashbackLockLogger,
    failClosed: boolean,
    tx?: TransactionToken | null,
  ): Promise<void>;

  /**
   * #3107 D3-B: one partner notice judged before it is written
   * (`applyPartnerReversal`, run unchanged): a reversal of a Confirmed order
   * becomes a take-back line on its member's balance (a debit in
   * `walletadjustments`, written once under its key, before the order's open
   * marker), an authoritative approval of an order with an open take-back
   * restores it (a credit, then the marker is cleared), and an operator write
   * that would move an order with an open take-back off approved is refused.
   * A line follows its member's merges to the kept account. It answers the
   * verdict, unlogged. A store failure throws, and a line the store refuses as
   * a duplicate of its key counts as written.
   */
  hasActivationEvents?(): boolean;

  abstract applyPartnerReversal(
    priced: StoredConversionRow,
    notice: PartnerReversalNotice,
    tx?: TransactionToken | null,
  ): Promise<PartnerReversalVerdict>;

  /**
   * #2889, #5218: an admin's Keep of an open hold. On a row whose
   * `conversion_id` is `conversionId`, whose `conversion_status` is
   * `quarantined`, whose `flag_reason` is one the reviewed release accepts
   * (`RELEASABLE_QUARANTINE_REASONS`), with no release receipt
   * (`hold_release` absent; a stored null counts as present) and not kept yet
   * (neither `hold_keep` nor `raw.hold_kept_at` present, a null of either
   * included), it sets the Keep record `hold_keep` (`at`, `by`, `note`) and
   * the forensic stamp `raw.hold_kept_at` (the ISO text of `now`),
   * `raw.hold_kept_by` and `raw.hold_kept_note`. Every other field, and every
   * other member of `raw`, stays as it was. Answers true when a row matched,
   * false when none did. Of two Keeps of one hold at once, one matches.
   */
  abstract recordHoldKeep(
    conversionId: unknown,
    keep: HoldKeepWrite,
    tx: TransactionToken | null,
    idleSession?: ClientSession,
  ): Promise<boolean>;

  /**
   * #5218 round 3: a change of the note of a Keep, on a row that is still an
   * open hold (`conversion_id`, `quarantined`, a releasable `flag_reason`, no
   * `hold_release`, as for `recordHoldKeep`).
   * - With `legacy` null, on a row whose `hold_keep` is an object and whose
   *   `hold_keep.version` is the `version` read (absent for 0), it sets
   *   `hold_keep.note_change` (`note`, `by`, `at`) and `hold_keep.version` to
   *   `version + 1`. The first Keep's `at`, `by` and `note` stay. Of two
   *   changes at once on one version, one matches.
   * - With `legacy`, on a row with no `hold_keep` and a `raw.hold_kept_at`,
   *   it sets `hold_keep` to the first Keep copied unchanged, with the
   *   `note_change` and `version` 1.
   * Nothing else of the row moves. Answers true when a row matched, false
   * when none did.
   */
  abstract recordHoldKeepNote(
    conversionId: unknown,
    change: HoldKeepNoteWrite,
    tx: TransactionToken | null,
    idleSession?: ClientSession,
  ): Promise<boolean>;
}
