import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoSponsorGoAdapter } from './sponsor-go.mongo.adapter';
import { describeSponsorGoPortContract } from './sponsor-go.port.contract';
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
import {
  SPONSOR_LINK_COLLECTION,
  SponsorLink,
  SponsorLinkSchema,
} from './schemas/sponsor-link.schema';
import {
  SPONSORED_MISSION_COLLECTION,
  SponsoredMission,
  SponsoredMissionSchema,
} from './schemas/sponsored-mission.schema';

/**
 * #6397 Part 4: the go port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoSponsorGoAdapter on a real MongoDB (#6397)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_sponsor_go_6397_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let links: Model<SponsorLink>;
  let missions: Model<SponsoredMission>;
  let campaigns: Model<SponsorCampaign>;
  let events: Model<AttributionEvent>;
  let brokenLinks: Model<SponsorLink>;
  let brokenMissions: Model<SponsoredMission>;
  let brokenCampaigns: Model<SponsorCampaign>;
  let brokenEvents: Model<AttributionEvent>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    links = connection.model(SponsorLink.name, SponsorLinkSchema);
    missions = connection.model(SponsoredMission.name, SponsoredMissionSchema);
    campaigns = connection.model(SponsorCampaign.name, SponsorCampaignSchema);
    events = connection.model(AttributionEvent.name, AttributionEventSchema);
    await Promise.all([
      links.createCollection(),
      missions.createCollection(),
      campaigns.createCollection(),
      events.createCollection(),
    ]);
    await Promise.all([
      links.createIndexes(),
      missions.createIndexes(),
      campaigns.createIndexes(),
      events.createIndexes(),
    ]);
    await createFailingView(
      connection,
      links.collection.name,
      'sponsor_links_down',
    );
    await createFailingView(
      connection,
      missions.collection.name,
      'sponsored_missions_down',
    );
    await createFailingView(
      connection,
      campaigns.collection.name,
      'sponsor_campaigns_down',
    );
    await createFailingView(
      connection,
      events.collection.name,
      'attribution_events_down',
    );
    brokenLinks = connection.model(
      `${SponsorLink.name}Failing`,
      SponsorLinkSchema,
      'sponsor_links_down',
    );
    brokenMissions = connection.model(
      `${SponsoredMission.name}Failing`,
      SponsoredMissionSchema,
      'sponsored_missions_down',
    );
    brokenCampaigns = connection.model(
      `${SponsorCampaign.name}Failing`,
      SponsorCampaignSchema,
      'sponsor_campaigns_down',
    );
    brokenEvents = connection.model(
      `${AttributionEvent.name}Failing`,
      AttributionEventSchema,
      'attribution_events_down',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const adapter = (
    linkModel: Model<SponsorLink>,
    missionModel: Model<SponsoredMission>,
    campaignModel: Model<SponsorCampaign>,
    eventModel: Model<AttributionEvent>,
  ) =>
    new MongoSponsorGoAdapter(
      linkModel,
      missionModel,
      campaignModel,
      eventModel,
    );

  describeSponsorGoPortContract('MongoDB', () => ({
    port: () => adapter(links, missions, campaigns, events),
    reset: async () => {
      await Promise.all([
        links.deleteMany({}),
        missions.deleteMany({}),
        campaigns.deleteMany({}),
        events.deleteMany({}),
      ]);
    },
    seedLink: async (doc) => {
      await links.collection.insertOne({
        _id: new Types.ObjectId(doc.id),
        mission_id: new Types.ObjectId(doc.missionId),
        code: doc.code,
        destination_kind: doc.destinationKind,
        affiliate_network: doc.affiliateNetwork,
        subid_map_json: doc.subidMap,
        is_active: doc.active,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
        updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      });
    },
    seedMission: async (doc) => {
      await missions.collection.insertOne({
        _id: new Types.ObjectId(doc.id),
        campaign_id: new Types.ObjectId(doc.campaignId),
        title_th: 'mission',
        cta_label_th: 'go',
        creative_url: 'https://cdn.example/c.webp',
        destination_url: doc.destinationUrl,
        multiplier: 1,
        sponsored_badge_required: true,
        placement: 'quest_board',
        status: doc.status,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
        updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      });
    },
    seedCampaign: async (doc) => {
      await campaigns.collection.insertOne({
        _id: new Types.ObjectId(doc.id),
        account_id: new Types.ObjectId('6397a2000000000000000099'),
        quest_id: doc.questId,
        month: '2026-11',
        sku: 'spark',
        slot_fee_satang: 0,
        cpa_type: 'fixed_thb',
        attr_window_days: 7,
        multiplier_cap: 1,
        margin_worksheet_url: 'https://example.test/margin',
        status: 'live',
        slot_exception_unpaid_live: false,
        source: doc.source,
        offer_id: doc.offerId,
        merchant_id: doc.merchantId,
        deeplink: doc.deeplink,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
        updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      });
    },
    seedClick: async (doc) => {
      await events.collection.insertOne({
        _id: new Types.ObjectId(doc.id),
        type: 'click',
        quest_id: 'quest-kept',
        mission_id: new Types.ObjectId(doc.missionId),
        sponsor_campaign_id: new Types.ObjectId(doc.sponsorCampaignId),
        link_id: new Types.ObjectId(doc.linkId),
        click_id: doc.clickId,
        user_id_internal: doc.userId,
        user_ref: 'u:kept',
        billable: false,
        billable_reason: 'click',
        occurred_at: doc.createdAt,
        received_at: doc.createdAt,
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
    brokenLinks: () => adapter(brokenLinks, missions, campaigns, events),
    brokenMissions: () => adapter(links, brokenMissions, campaigns, events),
    brokenCampaigns: () => adapter(links, missions, brokenCampaigns, events),
    brokenEvents: () => adapter(links, missions, campaigns, brokenEvents),
  }));

  it('keeps the sponsor link and click collections and their indexes', async () => {
    expect(links.collection.name).toBe(SPONSOR_LINK_COLLECTION);
    expect(missions.collection.name).toBe(SPONSORED_MISSION_COLLECTION);
    expect(campaigns.collection.name).toBe(SPONSOR_CAMPAIGN_COLLECTION);
    expect(events.collection.name).toBe(ATTRIBUTION_EVENT_COLLECTION);
    const indexes = await links.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_sponsor_link_code',
          key: { code: 1 },
          unique: true,
        }),
      ]),
    );
  });
});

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
