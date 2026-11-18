/**
 * The conversion ingest's catalogue and mint-evidence reads, as a port of the
 * data-access layer (#6466 Part 4). `ConversionIngestService` reads the offer
 * catalogue (`offers`) and the member's tracking links (`deeplinks`) through
 * it, and `MongoConversionIngestAdapter` is the MongoDB side. Every adapter
 * runs `conversion-ingest.port.contract.ts`.
 *
 * Both collections belong to other modules (the offer catalogue and the
 * Involve mint). Under the 18 Nov 2026 rule (#6402 question 2, option A) the
 * ingest reads them in its own adapter, with the queries it sent before.
 *
 * Every method is one read. The judgement stays in the service: which lookup
 * wins when several could answer, what an unusable catalogue id means, and
 * how a stored creation time becomes a date. A store failure throws: no
 * method answers null, false or an empty list for a database that is down.
 *
 * No method returns a store type. A link id crosses as the text of the id. A
 * member id comes in as text, and the adapter turns it into the store's own
 * kind where it filters on it, so text that is not a store id rejects before
 * any read. A catalogue field or a creation time crosses with the value it
 * was stored with. A field with no value (missing, or stored as null) comes
 * back absent or null, and the service reads the two the same way: a merchant
 * id with no value is 0, a catalogue id with no value is not usable, and a
 * creation time with no value judges nothing. No other field comes back.
 */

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
}
