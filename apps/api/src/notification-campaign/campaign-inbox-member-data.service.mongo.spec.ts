import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';
import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';
import { CampaignInboxMemberDataService } from './campaign-inbox-member-data.service';
import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';
import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
} from './schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
} from './schemas/campaign-inbox-item.schema';
import {
  NotificationCampaignDoc,
  NotificationCampaignSchema,
} from './schemas/notification-campaign.schema';

/**
 * #6400 Part 7: what a member's data export returns and what the erasure
 * removes, on a REAL MongoDB replica set, with two members' rows side by side.
 * Written and run green against the model-backed service first; the same
 * expectations hold on the port-backed one. Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ALICE = new Types.ObjectId('64b000000000000000000001');
const BOB = new Types.ObjectId('64b000000000000000000002');
const NOBODY = new Types.ObjectId('64b000000000000000000003');
const C1 = new Types.ObjectId('65f000000000000000000001');
const C2 = new Types.ObjectId('65f000000000000000000002');
const GONE = new Types.ObjectId('65f000000000000000000003');
const T1 = new Date('2026-09-20T03:00:00Z');
const T2 = new Date('2026-09-25T03:00:00Z');
const READ = new Date('2026-09-26T00:00:00Z');

describeLocalMongo('CampaignInboxMemberDataService on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `campaign_inbox_member_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let items: Model<CampaignInboxItem>;
  let cursors: Model<CampaignInboxCursor>;
  let campaigns: Model<NotificationCampaignDoc>;
  let service: CampaignInboxMemberDataService;

  const stored = (model: Model<never>) =>
    connection
      .collection(model.collection.name)
      .find({}, { projection: { __v: 0 } })
      .sort({ _id: 1 })
      .toArray();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    items = connection.model(CampaignInboxItem.name, CampaignInboxItemSchema);
    cursors = connection.model(
      CampaignInboxCursor.name,
      CampaignInboxCursorSchema,
    );
    campaigns = connection.model(
      NotificationCampaignDoc.name,
      NotificationCampaignSchema,
    );
    await Promise.all([
      items.createCollection(),
      cursors.createCollection(),
      campaigns.createCollection(),
    ]);
    await Promise.all([items.createIndexes(), cursors.createIndexes()]);
    service = new CampaignInboxMemberDataService(
      new MongoCampaignInboxItemAdapter(items as never),
      new MongoCampaignInboxCursorAdapter(cursors as never),
      new MongoNotificationCampaignAdapter(campaigns as never),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  beforeEach(async () => {
    await Promise.all([
      items.deleteMany({}),
      cursors.deleteMany({}),
      campaigns.deleteMany({}),
    ]);
    const id = (n: number) => new Types.ObjectId(`66a00000000000000000000${n}`);
    await connection.collection(items.collection.name).insertMany([
      // Alice: two items at one instant (the _id breaks the tie, newest first).
      { _id: id(1), user_id: ALICE, campaign_id: C1, created_at: T1 },
      { _id: id(2), user_id: ALICE, campaign_id: C2, created_at: T2 },
      { _id: id(3), user_id: ALICE, campaign_id: GONE, created_at: T2 },
      { _id: id(4), user_id: BOB, campaign_id: C1, created_at: T1 },
      { _id: id(5), user_id: BOB, campaign_id: C2, created_at: T2 },
    ]);
    await connection.collection(cursors.collection.name).insertMany([
      {
        _id: id(6),
        user_id: ALICE,
        read_through_at: READ,
        createdAt: T1,
        updatedAt: READ,
      },
      {
        _id: id(7),
        user_id: BOB,
        read_through_at: T1,
        createdAt: T1,
        updatedAt: T1,
      },
    ]);
    await connection.collection(campaigns.collection.name).insertMany([
      {
        _id: C1,
        name: 'internal name',
        category: 'service',
        copy: {
          en: { title: 'New shops', body: 'Take a look.' },
          th: { title: 'ร้านใหม่', body: 'ดูเลย' },
        },
        approved_by: 'admin-2',
        retract_reason: 'staff note',
      },
      {
        _id: C2,
        name: 'second',
        category: 'promotional',
        copy: { en: { title: 'Weekend boost', body: 'Ends Sunday.' } },
      },
    ]);
  });

  it('exports only the member own updates, newest first, allowlisted fields only', async () => {
    const alice = await service.gatherForUser(String(ALICE), 'th');
    expect(alice).toEqual({
      campaignUpdates: [
        // The tie at T2 is broken by _id, newest first; a deleted campaign
        // leaves only its id and the delivery time.
        { campaignId: String(GONE), deliveredAt: T2 },
        {
          campaignId: String(C2),
          category: 'promotional',
          title: 'Weekend boost',
          deliveredAt: T2,
        },
        {
          campaignId: String(C1),
          category: 'service',
          title: 'ร้านใหม่',
          deliveredAt: T1,
        },
      ],
      campaignUpdatesReadState: { readThroughAt: READ, updatedAt: READ },
    });
    expect(JSON.stringify(alice)).not.toMatch(/admin-2|staff note|internal/);

    const bob = await service.gatherForUser(String(BOB));
    expect(bob).toEqual({
      campaignUpdates: [
        {
          campaignId: String(C2),
          category: 'promotional',
          title: 'Weekend boost',
          deliveredAt: T2,
        },
        {
          campaignId: String(C1),
          category: 'service',
          title: 'New shops',
          deliveredAt: T1,
        },
      ],
      campaignUpdatesReadState: { readThroughAt: T1, updatedAt: T1 },
    });
  });

  it('exports empty sections for a member with no rows, and for a malformed id', async () => {
    const empty = { campaignUpdates: [], campaignUpdatesReadState: null };
    await expect(service.gatherForUser(String(NOBODY))).resolves.toEqual(empty);
    await expect(service.gatherForUser('not-an-id')).resolves.toEqual(empty);
  });

  it('erases exactly the member rows in both collections and keeps the other member and the campaigns', async () => {
    const itemsBefore = await stored(items as never);
    const cursorsBefore = await stored(cursors as never);
    const campaignsBefore = await stored(campaigns as never);

    await expect(service.purgeForUser(ALICE)).resolves.toEqual({
      items: 3,
      cursors: 1,
    });

    expect(await stored(items as never)).toEqual(
      itemsBefore.filter((row) => String(row.user_id) === String(BOB)),
    );
    expect(await stored(cursors as never)).toEqual(
      cursorsBefore.filter((row) => String(row.user_id) === String(BOB)),
    );
    expect(await stored(campaigns as never)).toEqual(campaignsBefore);
    await expect(service.gatherForUser(String(ALICE))).resolves.toEqual({
      campaignUpdates: [],
      campaignUpdatesReadState: null,
    });
    // Bob still exports in full.
    expect(
      (await service.gatherForUser(String(BOB))).campaignUpdates,
    ).toHaveLength(2);
  });

  it('answers zero and removes nothing for a member with no rows, and for a second erasure', async () => {
    const before = [
      await stored(items as never),
      await stored(cursors as never),
    ];
    await expect(service.purgeForUser(NOBODY)).resolves.toEqual({
      items: 0,
      cursors: 0,
    });
    await service.purgeForUser(ALICE);
    await expect(service.purgeForUser(ALICE)).resolves.toEqual({
      items: 0,
      cursors: 0,
    });
    const after = [
      await stored(items as never),
      await stored(cursors as never),
    ];
    expect(after[0]).toHaveLength(2);
    expect(after[1]).toHaveLength(1);
    expect(before[0]).toHaveLength(5);
  });
});
