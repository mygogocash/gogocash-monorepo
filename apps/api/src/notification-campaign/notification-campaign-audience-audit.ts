import mongoose from 'mongoose';
import type { NotificationCampaignAudience } from '@gogocash/contracts';
import { ObjectId } from 'mongodb';

import { buildCampaignAudienceFilter } from './notification-campaign-audience';

type GroupRow = { _id?: unknown; count?: number };
type FacetRow = {
  by_market?: GroupRow[];
  by_country?: GroupRow[];
  by_tier?: GroupRow[];
  cross_check?: Array<{ count?: number }>;
};

type AuditCollection = {
  findOne?(
    filter: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  countDocuments?(filter: Record<string, unknown>): Promise<number>;
  aggregate?(pipeline: Record<string, unknown>[]): {
    toArray(): Promise<FacetRow[]>;
  };
};

export type NotificationCampaignAudienceAuditDatabase = {
  collection(name: string): AuditCollection;
};

export type NotificationCampaignAudienceAuditReport = {
  audience_count: number;
  cross_check_count: number;
  counts_match: boolean;
  by_market: Array<{ value: string; count: number }>;
  by_country: Array<{ value: string; count: number }>;
  by_membership_tier: Array<{ value: string; count: number }>;
};

function groups(rows: GroupRow[] | undefined) {
  return (rows ?? []).map((row) => ({
    value:
      typeof row._id === 'string' && row._id.length > 0 ? row._id : '(unset)',
    count: Number(row.count ?? 0),
  }));
}

/**
 * Read-only campaign audience receipt.
 *
 * `countDocuments` is the preview/fan-out count. A separate aggregation counts
 * the same match while producing non-PII breakdowns; disagreement is explicit.
 */
export async function auditNotificationCampaignAudience(
  database: NotificationCampaignAudienceAuditDatabase,
  campaignId: string,
): Promise<NotificationCampaignAudienceAuditReport> {
  if (!ObjectId.isValid(campaignId)) {
    throw new Error('campaign-id must be a Mongo ObjectId.');
  }
  const campaigns = database.collection('notification_campaigns');
  const users = database.collection('users');
  if (!campaigns.findOne || !users.countDocuments || !users.aggregate) {
    throw new Error('Audience audit database is missing required operations.');
  }

  const campaign = await campaigns.findOne(
    { _id: new ObjectId(campaignId) },
    { projection: { market: 1, audience: 1 } },
  );
  if (!campaign) throw new Error('Campaign not found.');

  const filter = buildCampaignAudienceFilter(
    String(campaign.market ?? ''),
    campaign.audience as NotificationCampaignAudience | undefined,
  );
  const audienceCount = await users.countDocuments(filter);
  const [facets] = await users
    .aggregate([
      { $match: filter },
      {
        $facet: {
          by_market: [
            {
              $group: {
                _id: mongoose.trusted({ $ifNull: ['$market', '(unset)'] }),
                count: mongoose.trusted({ $sum: 1 }),
              },
            },
            { $sort: { _id: 1 } },
          ],
          by_country: [
            {
              $group: {
                _id: mongoose.trusted({ $ifNull: ['$country', '(unset)'] }),
                count: mongoose.trusted({ $sum: 1 }),
              },
            },
            { $sort: { _id: 1 } },
          ],
          by_tier: [
            {
              $group: {
                _id: mongoose.trusted({
                  $ifNull: ['$membership_tier', '(unset)'],
                }),
                count: mongoose.trusted({ $sum: 1 }),
              },
            },
            { $sort: { _id: 1 } },
          ],
          cross_check: [{ $count: 'count' }],
        },
      },
    ])
    .toArray();
  const crossCheckCount = Number(facets?.cross_check?.[0]?.count ?? 0);

  return {
    audience_count: audienceCount,
    cross_check_count: crossCheckCount,
    counts_match: audienceCount === crossCheckCount,
    by_market: groups(facets?.by_market),
    by_country: groups(facets?.by_country),
    by_membership_tier: groups(facets?.by_tier),
  };
}
