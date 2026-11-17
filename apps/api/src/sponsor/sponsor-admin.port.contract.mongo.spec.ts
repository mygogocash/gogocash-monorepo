import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  ATTRIBUTION_EVENT_COLLECTION,
  AttributionEvent,
  AttributionEventSchema,
} from './schemas/attribution-event.schema';
import {
  SPONSOR_ACCOUNT_COLLECTION,
  SponsorAccount,
  SponsorAccountSchema,
} from './schemas/sponsor-account.schema';
import {
  SPONSOR_CAMPAIGN_COLLECTION,
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';
import {
  SPONSOR_INVOICE_COLLECTION,
  SponsorInvoice,
  SponsorInvoiceSchema,
} from './schemas/sponsor-invoice.schema';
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
import { MongoSponsorAdminAdapter } from './sponsor-admin.mongo.adapter';
import {
  describeSponsorAdminPortContract,
  type SponsorEntity,
} from './sponsor-admin.port.contract';

/**
 * #6397 Part 5: the sponsor admin port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`). The
 * contract has no in-memory fake: the CI-run column for this port is
 * sponsor.service.spec.ts (the service over a stub port) and
 * sponsor-admin.mongo.adapter.spec.ts (the adapter over stub models).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Collections = {
  accounts: Model<SponsorAccount>;
  campaigns: Model<SponsorCampaign>;
  missions: Model<SponsoredMission>;
  links: Model<SponsorLink>;
  events: Model<AttributionEvent>;
  invoices: Model<SponsorInvoice>;
};

/** The fields of each entity that hold the id of another row. */
const REFERENCES: Record<SponsorEntity, readonly string[]> = {
  account: ['_id'],
  campaign: ['_id', 'account_id'],
  mission: ['_id', 'campaign_id'],
  link: ['_id', 'mission_id'],
  invoice: ['_id', 'campaign_id'],
  event: ['_id', 'mission_id', 'sponsor_campaign_id', 'link_id'],
};

const COLLECTION_OF: Record<SponsorEntity, keyof Collections> = {
  account: 'accounts',
  campaign: 'campaigns',
  mission: 'missions',
  link: 'links',
  invoice: 'invoices',
  event: 'events',
};

describeLocalMongo('MongoSponsorAdminAdapter on a real MongoDB (#6397)', () => {
  jest.setTimeout(120_000);
  const database = `data_access_sponsor_admin_6397_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let collections: Collections;
  let broken: Collections;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    collections = {
      accounts: connection.model(SponsorAccount.name, SponsorAccountSchema),
      campaigns: connection.model(SponsorCampaign.name, SponsorCampaignSchema),
      missions: connection.model(SponsoredMission.name, SponsoredMissionSchema),
      links: connection.model(SponsorLink.name, SponsorLinkSchema),
      events: connection.model(AttributionEvent.name, AttributionEventSchema),
      invoices: connection.model(SponsorInvoice.name, SponsorInvoiceSchema),
    };
    const all = Object.values(collections) as Array<Model<never>>;
    await Promise.all(all.map((model) => model.createCollection()));
    await Promise.all(all.map((model) => model.createIndexes()));
    const failing = (key: keyof Collections, schema: unknown, name: string) => {
      const view = `${collections[key].collection.name}_down`;
      return createFailingView(
        connection,
        collections[key].collection.name,
        view,
      ).then(() => connection.model(`${name}Failing`, schema as never, view));
    };
    broken = {
      accounts: await failing(
        'accounts',
        SponsorAccountSchema,
        SponsorAccount.name,
      ),
      campaigns: await failing(
        'campaigns',
        SponsorCampaignSchema,
        SponsorCampaign.name,
      ),
      missions: await failing(
        'missions',
        SponsoredMissionSchema,
        SponsoredMission.name,
      ),
      links: await failing('links', SponsorLinkSchema, SponsorLink.name),
      events: await failing(
        'events',
        AttributionEventSchema,
        AttributionEvent.name,
      ),
      invoices: await failing(
        'invoices',
        SponsorInvoiceSchema,
        SponsorInvoice.name,
      ),
    } as Collections;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const adapter = (models: Collections) =>
    new MongoSponsorAdminAdapter(
      models.accounts,
      models.campaigns,
      models.missions,
      models.links,
      models.events,
      models.invoices,
    );

  describeSponsorAdminPortContract('MongoDB', () => ({
    port: () => adapter(collections),
    brokenPort: () => adapter(broken),
    reset: async () => {
      await Promise.all(
        Object.values(collections).map((model) =>
          (model as Model<never>).deleteMany({}),
        ),
      );
    },
    seed: async (entity, row) => {
      const stored: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) {
        if (value === undefined) continue;
        stored[key] = REFERENCES[entity].includes(key)
          ? new Types.ObjectId(value as string)
          : value;
      }
      await collections[COLLECTION_OF[entity]].collection.insertOne(
        stored as never,
      );
    },
    stored: async (entity, hex) => {
      const row = await collections[COLLECTION_OF[entity]].collection.findOne({
        _id: new Types.ObjectId(hex) as never,
      });
      return row ? plainStored(row as Record<string, unknown>) : null;
    },
    storedAll: async (entity) => {
      const rows = await collections[COLLECTION_OF[entity]].collection
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return rows.map((row) => plainStored(row as Record<string, unknown>));
    },
  }));

  it('answers an ObjectId nested in a free-form field as its hex string, on a link and on an event', async () => {
    const port = adapter(collections);
    const nested = new Types.ObjectId('6397d40000000000000000f9');
    const stamp = new Date('2026-10-01T00:00:00.000Z');
    const linkId = new Types.ObjectId('6397d40000000000000000d1');
    await collections.links.collection.insertOne({
      _id: linkId,
      mission_id: new Types.ObjectId('6397d40000000000000000b1'),
      code: 'nested',
      destination_kind: 'saas_redirect',
      subid_map_json: { deep: { id: nested }, list: [nested, 1], plain: 'x' },
      is_active: true,
      createdAt: stamp,
      updatedAt: stamp,
    } as never);
    const link = await port.findLink(linkId.toHexString());
    expect(link?.subid_map_json).toEqual({
      deep: { id: nested.toHexString() },
      list: [nested.toHexString(), 1],
      plain: 'x',
    });
    await collections.events.collection.insertOne({
      _id: new Types.ObjectId('6397d40000000000000000e9'),
      type: 'click',
      occurred_at: stamp,
      meta_json: { ref: nested, refs: [nested] },
    } as never);
    const [event] = await port.listRecentEvents(1);
    expect(event.meta_json).toEqual({
      ref: nested.toHexString(),
      refs: [nested.toHexString()],
    });
    await collections.links.deleteMany({});
    await collections.events.deleteMany({});
  });

  it('keeps the six sponsor collections and their indexes', async () => {
    expect(collections.accounts.collection.name).toBe(
      SPONSOR_ACCOUNT_COLLECTION,
    );
    expect(collections.campaigns.collection.name).toBe(
      SPONSOR_CAMPAIGN_COLLECTION,
    );
    expect(collections.missions.collection.name).toBe(
      SPONSORED_MISSION_COLLECTION,
    );
    expect(collections.links.collection.name).toBe(SPONSOR_LINK_COLLECTION);
    expect(collections.events.collection.name).toBe(
      ATTRIBUTION_EVENT_COLLECTION,
    );
    expect(collections.invoices.collection.name).toBe(
      SPONSOR_INVOICE_COLLECTION,
    );
    expect(await collections.links.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_sponsor_link_code',
          key: { code: 1 },
          unique: true,
        }),
      ]),
    );
    expect(await collections.invoices.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'sponsor_invoice_campaign_kind',
          key: { campaign_id: 1, kind: 1 },
        }),
      ]),
    );
  });
});

function plainStored(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) out[key] = plainValue(value);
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
