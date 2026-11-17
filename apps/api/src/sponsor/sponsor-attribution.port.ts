/**
 * The ecom attribution port (#6397 Part 4).
 * SponsorAttributionService joins a conversion to the latest click and
 * upserts the track, confirm or reject row through it.
 * MongoSponsorAttributionAdapter is the MongoDB side.
 *
 * A click is the newest row at or before the conversion time, for that
 * member, with billable_reason `click`. The confirm upsert stores one row per
 * conversion: the insert writes every field, and a match moves only the two
 * times and, when billable, the billable stamp (#6714). 'raced' is the unique
 * fence refusing a second insert; the caller then patches the row the winner
 * stored. A track or reject upsert has no unique fence. Any other store failure
 * throws. No row is a balance write.
 */

export type AttributionClickRow = {
  linkId: string | null;
  clickId: string | null;
  questId: string;
  missionId: string;
  sponsorCampaignId: string;
  occurredAt: Date;
};

export type AttributionCampaignMatch = {
  attrWindowDays: number | null;
  offerId: number | null;
  merchantId: number | null;
};

/** The fields the confirm insert and the track/reject update store. */
export type AttributionWriteFields = {
  type: 'track' | 'confirm' | 'reject';
  conversionId: string;
  billable: boolean;
  billableReason: string;
  occurredAt: Date;
  receivedAt: Date;
  userId: string;
  linkId: string | null;
  clickId: string | null;
  questId: string;
  missionId: string;
  sponsorCampaignId: string;
  /** Null omits the key. Zero is stored. */
  gmvSatang: number | null;
};

/**
 * What a confirm upsert sets on the row it matches. billable false omits
 * the billable keys, the same conditional the service sent.
 */
export type ConfirmTouch = {
  billable: boolean;
  occurredAt: Date;
  receivedAt: Date;
};

export type AttributionUpsertResult = 'stored' | 'raced';

export abstract class SponsorAttributionPort {
  /**
   * The newest click for this member at or before `occurredAt`.
   * A later click, another member's click, and a non-click row are not it.
   * A store error is rethrown.
   */
  abstract findLastClick(
    userId: string,
    occurredAt: Date,
  ): Promise<AttributionClickRow | null>;

  /**
   * The campaign's window and the offer and merchant it may join.
   * A missing campaign is null. A store error is rethrown.
   */
  abstract findCampaignMatch(
    campaignId: string,
  ): Promise<AttributionCampaignMatch | null>;

  /**
   * Insert the confirm, or match the one this conversion already has.
   * An insert stores `fields`, with `touch` over them. A match applies only
   * `touch`: the fields stored on insert never change, and a touch that is
   * not billable leaves the billable stamp as it was. Both are 'stored'.
   * 'raced' is the unique fence refusing a second insert. Any other store
   * error is rethrown.
   */
  abstract upsertConfirm(
    fields: AttributionWriteFields,
    touch: ConfirmTouch,
  ): Promise<AttributionUpsertResult>;

  /**
   * Set the billable stamp on the confirm this conversion already has.
   * Another conversion's row is left as it was. A store error is rethrown.
   */
  abstract patchConfirm(
    conversionId: string,
    touch: ConfirmTouch,
  ): Promise<void>;

  /**
   * Insert or replace the track or reject for this conversion.
   * There is no unique fence, so two writers at once may each insert.
   * A store error is rethrown.
   */
  abstract upsertOpen(fields: AttributionWriteFields): Promise<void>;
}
