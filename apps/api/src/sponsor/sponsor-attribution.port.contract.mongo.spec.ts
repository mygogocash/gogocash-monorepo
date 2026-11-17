import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSponsorAttributionAdapter } from './sponsor-attribution.mongo.adapter';
import { describeSponsorAttributionPortContract } from './sponsor-attribution.port.contract';
import {
  ATTRIBUTION_EVENT_COLLECTION,
  AttributionEvent,
  AttributionEventSchema,
} from './schemas/attribution-event.schema';
import {
  SPONSOR_CAMPAIGN_COLLECTION,
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';

/**
 * #6397 Part 4: the attribution port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const EVENTS_DOWN = 'attribution_events_down';
const CAMPAIGNS_DOWN = 'sponsor_campaigns_down';

describeLocalMongo(
  'MongoSponsorAttributionAdapter on a real MongoDB (#6397)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_sponsor_attr_6397_${process.pid}_${Date.now()}`;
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
          monitorCommands: true,
        })
        .asPromise();
      events = connection.model(AttributionEvent.name, AttributionEventSchema);
      campaigns = connection.model(SponsorCampaign.name, SponsorCampaignSchema);
      await events.createCollection();
      await campaigns.createCollection();
      await events.createIndexes();
      await campaigns.createIndexes();
      await createFailingView(connection, events.collection.name, EVENTS_DOWN);
      await createFailingView(
        connection,
        campaigns.collection.name,
        CAMPAIGNS_DOWN,
      );
      brokenEvents = connection.model(
        `${AttributionEvent.name}Failing`,
        AttributionEventSchema,
        EVENTS_DOWN,
      );
      brokenCampaigns = connection.model(
        `${SponsorCampaign.name}Failing`,
        SponsorCampaignSchema,
        CAMPAIGNS_DOWN,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSponsorAttributionPortContract('MongoDB', () => ({
      port: () => new MongoSponsorAttributionAdapter(events, campaigns),
      reset: async () => {
        await events.deleteMany({});
        await campaigns.deleteMany({});
      },
      seedClick: async (doc) => {
        await events.collection.insertOne({
          _id: new Types.ObjectId(doc.id),
          type: doc.type ?? 'click',
          quest_id: doc.questId,
          mission_id: new Types.ObjectId(doc.missionId),
          sponsor_campaign_id: new Types.ObjectId(doc.sponsorCampaignId),
          link_id: new Types.ObjectId(doc.linkId),
          click_id: doc.clickId,
          user_id_internal: doc.userId,
          billable: false,
          billable_reason: doc.billableReason ?? 'click',
          occurred_at: doc.occurredAt,
          received_at: doc.occurredAt,
          sandbox: false,
          createdAt: doc.occurredAt,
          updatedAt: doc.occurredAt,
        });
      },
      seedCampaign: async (doc) => {
        await campaigns.collection.insertOne({
          _id: new Types.ObjectId(doc.id),
          account_id: new Types.ObjectId('6397a1000000000000000099'),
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
          offer_id: doc.offerId,
          merchant_id: doc.merchantId,
          createdAt: new Date('2026-11-01T00:00:00.000Z'),
          updatedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
      seedEvent: async (doc) => {
        await events.collection.insertOne({
          _id: new Types.ObjectId(doc.id),
          type: doc.type,
          conversion_id: doc.conversionId,
          quest_id: doc.questId,
          mission_id: new Types.ObjectId(doc.missionId),
          sponsor_campaign_id: new Types.ObjectId(doc.sponsorCampaignId),
          user_id_internal: doc.userId,
          billable: doc.billable,
          billable_reason: doc.billableReason,
          occurred_at: doc.occurredAt,
          received_at: doc.receivedAt,
          sandbox: false,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
        });
      },
      storedEvents: async () => {
        const rows = await events.collection
          .find({}, { sort: { _id: 1 } })
          .toArray();
        return rows.map((row) => plainStored(row));
      },
      brokenEvents: () =>
        new MongoSponsorAttributionAdapter(brokenEvents, campaigns),
      brokenCampaigns: () =>
        new MongoSponsorAttributionAdapter(events, brokenCampaigns),
    }));

    it('keeps the attribution_events collection and its indexes', async () => {
      expect(events.collection.name).toBe(ATTRIBUTION_EVENT_COLLECTION);
      const indexes = await events.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_attribution_conversion_confirm',
            key: { conversion_id: 1 },
            unique: true,
          }),
          expect.objectContaining({
            name: 'uniq_attribution_saas_idempotency',
            key: { idempotency_key: 1 },
            unique: true,
          }),
          expect.objectContaining({
            name: 'attribution_user_mission_occurred',
            key: { user_id_internal: 1, mission_id: 1, occurred_at: -1 },
          }),
        ]),
      );
      expect(campaigns.collection.name).toBe(SPONSOR_CAMPAIGN_COLLECTION);
    });

    it('sends the newest-first sort on the click read', async () => {
      const sorts: unknown[] = [];
      const client = connection.getClient();
      const listener = (event: {
        commandName: string;
        command: { find?: unknown; sort?: unknown };
      }) => {
        if (event.commandName !== 'find') return;
        if (event.command.find !== events.collection.name) return;
        sorts.push(event.command.sort);
      };
      client.on('commandStarted', listener);
      try {
        await new MongoSponsorAttributionAdapter(
          events,
          campaigns,
        ).findLastClick('user-6397-a', new Date('2026-11-17T05:00:00.000Z'));
      } finally {
        client.off('commandStarted', listener);
      }
      const sort = sorts[0];
      const plain = sort instanceof Map ? Object.fromEntries(sort) : sort;
      expect(plain).toEqual({ occurred_at: -1 });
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
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plainValue(inner);
    }
    return out;
  }
  return value;
}
