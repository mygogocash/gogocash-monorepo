import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSponsorAttributionAdapter } from './sponsor-attribution.mongo.adapter';
import { describeSponsorAttributionPortContract } from './sponsor-attribution.port.contract';
import { SponsorAttributionService } from './sponsor-attribution.service';
import {
  SPONSOR_REQUIRED_INDEXES,
  sponsorIndexMatches,
} from './sponsor-index.contract';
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
 * #6397 Part 4: the attribution port on a real MongoDB replica set, and the
 * confirm fence it races against (#6714). Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (`npm run test:mongo`).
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
      storedKinds: async () => {
        const rows = await events.collection
          .find({}, { sort: { _id: 1 } })
          .toArray();
        return rows.map((row) => storedKinds(row));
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

    it('builds the confirm fence from the schema exactly as migrate:sponsor-indexes requires it', async () => {
      // The race in the contract proves this index, so it must be the one
      // production gets from the migration (#6721), not a hand-written copy.
      const required = SPONSOR_REQUIRED_INDEXES.find(
        (index) => index.name === 'uniq_attribution_conversion_confirm',
      );
      expect(required?.collection).toBe(ATTRIBUTION_EVENT_COLLECTION);
      const indexes = await events.collection.indexes();
      const fence = indexes.filter(
        (index) => index.name === 'uniq_attribution_conversion_confirm',
      );
      expect(fence).toHaveLength(1);
      expect(sponsorIndexMatches(fence[0]!, required!)).toBe(true);
    });

    it('two deliveries of one approved conversion at once, through the service, leave one billable confirm in each of 20 rounds', async () => {
      await events.deleteMany({});
      await campaigns.deleteMany({});
      await campaigns.collection.insertOne({
        _id: new Types.ObjectId('6714a1000000000000000001'),
        attr_window_days: 7,
        offer_id: 101,
        merchant_id: 202,
      });
      await events.collection.insertOne({
        _id: new Types.ObjectId('6714a1000000000000000011'),
        type: 'click',
        quest_id: 'quest-a',
        mission_id: new Types.ObjectId('6714a1000000000000000003'),
        sponsor_campaign_id: new Types.ObjectId('6714a1000000000000000001'),
        link_id: new Types.ObjectId('6714a1000000000000000005'),
        click_id: 'clk_race',
        user_id_internal: 'user-6714',
        billable: false,
        billable_reason: 'click',
        occurred_at: new Date('2026-11-16T05:00:00.000Z'),
        received_at: new Date('2026-11-16T05:00:00.000Z'),
        sandbox: false,
      });
      // The real adapter. Each confirm upsert waits until both deliveries
      // have read their click and campaign, so the two writes start together
      // (unheld, the reads drifted them apart: no round raced before round
      // 54 of 200), and each answer is noted.
      const adapter = new MongoSponsorAttributionAdapter(events, campaigns);
      const upsert = adapter.upsertConfirm.bind(adapter);
      const answers: Array<{ occurredAt: number; result: string }> = [];
      let waiting: Array<() => void> = [];
      adapter.upsertConfirm = async (fields, touch) => {
        await new Promise<void>((go) => {
          const alone = setTimeout(go, 5_000);
          waiting.push(() => {
            clearTimeout(alone);
            go();
          });
          if (waiting.length === 2) waiting.forEach((release) => release());
        });
        const result = await upsert(fields, touch);
        answers.push({ occurredAt: fields.occurredAt.getTime(), result });
        return result;
      };
      const service = new SponsorAttributionService(adapter);
      const priced = (conversionId: string, at: string) => ({
        conversion_id: conversionId,
        conversion_status: 'approved',
        user_id: 'user-6714',
        offer_id: 101,
        merchant_id: 202,
        datetime_conversion: at,
      });
      let racedRounds = 0;
      for (let round = 0; round < 20; round += 1) {
        const conversionId = `conv-6714-race-${round}`;
        answers.length = 0;
        waiting = [];
        // Both deliveries start before either is awaited.
        await Promise.all([
          service.observeConversion(
            priced(conversionId, '2026-11-17T05:00:00.000Z'),
          ),
          service.observeConversion(
            priced(conversionId, '2026-11-17T06:00:00.000Z'),
          ),
        ]);
        // observeConversion logs a failed write instead of throwing it: an
        // answer from each delivery shows that neither upsert failed.
        expect(answers).toHaveLength(2);
        const rows = await events
          .find({ conversion_id: conversionId })
          .lean()
          .exec();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          type: 'confirm',
          billable: true,
          billable_reason: 'confirmed',
        });
        const raced = answers.filter((answer) => answer.result === 'raced');
        expect(raced.length).toBeLessThan(2);
        if (raced.length === 1) {
          racedRounds += 1;
          // The raced delivery's patch came after the winner's insert.
          expect(new Date(rows[0]!.occurred_at).getTime()).toBe(
            raced[0]!.occurredAt,
          );
        }
      }
      expect(racedRounds).toBeGreaterThan(0);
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

function storedKinds(row: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === '__v') continue;
    out[key] = kindOf(value);
  }
  return out;
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (value instanceof Date) return 'date';
  if ((value as { _bsontype?: unknown } | undefined)?._bsontype === 'ObjectId')
    return 'id';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return typeof value;
  }
  return 'other';
}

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
