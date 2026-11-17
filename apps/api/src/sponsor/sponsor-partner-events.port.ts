/**
 * The partner-event port (#6397 Part 4).
 * SponsorPartnerEventsService reads an idempotency row, the click join and
 * the campaign window, then inserts the SaaS event, through it.
 * MongoSponsorPartnerEventsAdapter is the MongoDB side.
 *
 * An idempotency read is the SaaS row for that key, not a click that happens
 * to store the same key. insertEvent answers 'duplicate' when the unique
 * fence refuses a second insert. meta_json comes back with every key that
 * went in. A store error is rethrown. No row is a balance write.
 */

export type PartnerEventSnapshot = {
  id: string;
  billable: boolean;
  billableReason: string | null;
  sandbox: boolean;
  meta: Record<string, unknown> | null;
};

export type PartnerClickJoin = {
  linkId: string | null;
  userId: string | null;
  occurredAt: Date;
};

export type PartnerClickQuery = {
  clickId: string;
  questId: string;
  missionId: string;
  campaignId: string;
  occurredAt: Date;
};

export type PartnerEventInsert = {
  type: 'trial_started' | 'activated' | 'paid_converted';
  questId: string;
  missionId: string;
  sponsorCampaignId: string;
  clickId: string | null;
  linkId: string | null;
  idempotencyKey: string;
  userRef: string | null;
  userId: string | null;
  billable: boolean;
  billableReason: string;
  occurredAt: Date;
  receivedAt: Date;
  meta: Record<string, unknown>;
  sandbox: boolean;
};

export type PartnerInsertResult = { id: string } | 'duplicate';

export abstract class SponsorPartnerEventsPort {
  /**
   * The SaaS row for this idempotency key, or null. A click is not a match.
   * A store error is rethrown.
   */
  abstract findByIdempotency(
    idempotencyKey: string,
  ): Promise<PartnerEventSnapshot | null>;

  /**
   * The newest click for that id, quest, mission and campaign at or before
   * `occurredAt`. A store error is rethrown.
   */
  abstract findClick(
    query: PartnerClickQuery,
  ): Promise<PartnerClickJoin | null>;

  /**
   * The campaign's attr_window_days, including zero, or null when the
   * campaign or the field is missing. A store error is rethrown.
   */
  abstract findAttrWindowDays(campaignId: string): Promise<number | null>;

  /**
   * Insert the SaaS event. 'duplicate' is the unique fence refusing a second
   * insert of the same idempotency key. Any other store error is rethrown.
   */
  abstract insertEvent(event: PartnerEventInsert): Promise<PartnerInsertResult>;
}
