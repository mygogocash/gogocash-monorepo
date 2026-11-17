/**
 * The ecom attribution port (#6397 Part 4).
 * SponsorAttributionService joins a conversion to the latest click and
 * upserts the track, confirm or reject row through it.
 * MongoSponsorAttributionAdapter is the MongoDB side.
 *
 * A click is the newest row at or before the conversion time, for that
 * member, with billable_reason `click`. The confirm upsert is the update the
 * service already sent: `billable` is in both `$setOnInsert` and `$set`, so
 * the store refuses it and the row is not written. 'raced' is only the unique
 * fence, which that refusal never reaches. The patch writes one confirm.
 * A track or reject upsert has no unique fence. Any other store failure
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
   * 'raced' is the unique fence refusing a second insert. A matching
   * upsert is 'stored' and applies `touch`. Any other store error is rethrown.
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
