/**
 * The sponsored `/go` port (#6397 Part 4).
 * SponsorGoService reads the live link, its mission and its campaign, then
 * writes the click, through it. MongoSponsorGoAdapter is the MongoDB side.
 *
 * An active link is the one row with that code and is_active true. The
 * mission and the campaign are that id or null. insertClick writes one
 * click and does not change any other row. subid_map_json comes back with
 * every key that was stored. A store error is rethrown. No row is a
 * balance write.
 */

export type SponsorGoLink = {
  id: string;
  missionId: string;
  destinationKind: string;
  affiliateNetwork: string | null;
  subidMap: Record<string, unknown> | null;
};

export type SponsorGoMission = {
  id: string;
  campaignId: string;
  status: string;
  destinationUrl: string;
};

export type SponsorGoCampaign = {
  id: string;
  questId: string;
  source: string | null;
  offerId: number | null;
  merchantId: number | null;
  deeplink: string | null;
};

export type SponsorGoClick = {
  linkId: string;
  questId: string;
  missionId: string;
  sponsorCampaignId: string;
  clickId: string;
  userId: string;
  userRef: string;
  occurredAt: Date;
  receivedAt: Date;
};

export abstract class SponsorGoPort {
  /** The active link for this code, or null. A store error is rethrown. */
  abstract findActiveLink(code: string): Promise<SponsorGoLink | null>;

  /** That mission, or null. A store error is rethrown. */
  abstract findMission(id: string): Promise<SponsorGoMission | null>;

  /** That campaign, or null. A store error is rethrown. */
  abstract findCampaign(id: string): Promise<SponsorGoCampaign | null>;

  /**
   * Store one click. Another click is left as it was, including its audit
   * timestamps. A store error is rethrown.
   */
  abstract insertClick(click: SponsorGoClick): Promise<void>;
}
