import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSponsorPartnerEventsAdapter } from './sponsor-partner-events.mongo.adapter';
import { describeSponsorPartnerEventsPortContract } from './sponsor-partner-events.port.contract';
import {
  ATTRIBUTION_EVENT_COLLECTION,
  AttributionEvent,
  AttributionEventSchema,
} from './schemas/attribution-event.schema';
import {
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';

/**
 * #6397 Part 4: the partner-event port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoSponsorPartnerEventsAdapter on a real MongoDB (#6397)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_sponsor_partner_6397_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let events: Model<AttributionEvent>;
    let campaigns: Model<SponsorCampaign>;
    let brokenEvents: Model<AttributionEvent>;
    let brokenCampaigns: Model<SponsorCampaign>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      events = connection.model(AttributionEvent.name, AttributionEventSchema);
      campaigns = connection.model(SponsorCampaign.name, SponsorCampaignSchema);
      await events.createCollection();
      await campaigns.createCollection();
      await events.createIndexes();
      await campaigns.createIndexes();
      await createFailingView(
        connection,
        events.collection.name,
        'attribution_events_down',
      );
      await createFailingView(
        connection,
        campaigns.collection.name,
        'sponsor_campaigns_down',
      );
      brokenEvents = connection.model(
        `${AttributionEvent.name}Failing`,
        AttributionEventSchema,
        'attribution_events_down',
      );
      brokenCampaigns = connection.model(
        `${SponsorCampaign.name}Failing`,
        SponsorCampaignSchema,
        'sponsor_campaigns_down',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSponsorPartnerEventsPortContract('MongoDB', () => ({
      port: () => new MongoSponsorPartnerEventsAdapter(events, campaigns),
      reset: async () => {
        await events.deleteMany({});
        await campaigns.deleteMany({});
      },
      seedEvent: async (doc) => {
        await events.collection.insertOne({
          _id: new Types.ObjectId(doc.id),
          type: doc.type,
          quest_id: doc.questId,
          mission_id: new Types.ObjectId(doc.missionId),
          sponsor_campaign_id: new Types.ObjectId(doc.sponsorCampaignId),
          ...(doc.clickId ? { click_id: doc.clickId } : {}),
          ...(doc.linkId ? { link_id: new Types.ObjectId(doc.linkId) } : {}),
          ...(doc.userId ? { user_id_internal: doc.userId } : {}),
          idempotency_key: doc.idempotencyKey,
          billable: doc.billable ?? false,
          ...(doc.billableReason
            ? { billable_reason: doc.billableReason }
            : {}),
          occurred_at: doc.occurredAt,
          received_at: doc.occurredAt,
          ...(doc.meta ? { meta_json: doc.meta } : {}),
          sandbox: doc.sandbox ?? false,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
        });
      },
      seedCampaign: async (doc) => {
        await campaigns.collection.insertOne({
          _id: new Types.ObjectId(doc.id),
          account_id: new Types.ObjectId('6397a3000000000000000099'),
          quest_id: 'quest-a',
          month: '2026-11',
          sku: 'spark',
          slot_fee_satang: 0,
          cpa_type: 'fixed_thb',
          attr_window_days: doc.attrWindowDays,
          multiplier_cap: 1,
          margin_worksheet_url: 'https://example.test/margin',
          status: 'live',
          slot_exception_unpaid_live: false,
          createdAt: new Date('2026-11-01T00:00:00.000Z'),
          updatedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
      storedEvents: async () => {
        const rows = await events.collection
          .find({}, { sort: { _id: 1 } })
          .toArray();
        return rows.map((row) => plainStored(row));
      },
      brokenEvents: () =>
        new MongoSponsorPartnerEventsAdapter(brokenEvents, campaigns),
      brokenCampaigns: () =>
        new MongoSponsorPartnerEventsAdapter(events, brokenCampaigns),
    }));

    it('keeps the attribution_events collection', async () => {
      expect(events.collection.name).toBe(ATTRIBUTION_EVENT_COLLECTION);
    });
  },
);

function plainStored(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === '__v') continue;
    out[key] = plainValue(value);
  }
  return out;
}

function plainValue(value: unknown): unknown {
  if (value instanceof Date) return value;
  if (
    value !== null &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString: () => string }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  if (Array.isArray(value)) return value.map((item) => plainValue(item));
  if (value !== null && typeof value === 'object') {
    const nested: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      nested[key] = plainValue(inner);
    }
    return nested;
  }
  return value;
}
