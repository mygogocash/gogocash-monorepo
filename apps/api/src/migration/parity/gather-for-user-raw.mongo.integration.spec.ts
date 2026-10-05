import { randomUUID } from 'node:crypto';

import mongoose, { type Connection, Types } from 'mongoose';

import { hmacId } from '../hmac-id';
import { readOnlySource } from '../read-only-source';
import {
  RAW_GATHER_SECTIONS,
  describeRawGather,
  gatherForUserRaw,
} from './gather-for-user-raw';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const KEY = Buffer.alloc(32, 4);
const { BSON, Int32 } = mongoose.mongo;

/** Commands that write or change schema; the gather may send none. */
const WRITE_COMMANDS = new Set([
  'insert',
  'update',
  'delete',
  'findAndModify',
  'bulkWrite',
  'create',
  'drop',
  'dropDatabase',
  'createIndexes',
  'dropIndexes',
  'renameCollection',
  'collMod',
]);
const READ_COMMANDS = new Set(['find', 'getMore', 'killCursors']);

/**
 * #3011 — the Mongo side of the per-user parity gather against a real
 * MongoDB: real raw bytes (an Int32 must stay an Int32), the server's own
 * matching of ObjectId versus string ids, and a command log proving the
 * gather sends nothing but reads.
 */
describeWithMongo('gatherForUserRaw real-Mongo contract', () => {
  let connection: Connection;
  let dbName: string;
  const commands: { name: string; db: string }[] = [];

  const member = new Types.ObjectId();
  const other = new Types.ObjectId();
  const linkedMcb = new Types.ObjectId();
  const memberThread = new Types.ObjectId();
  const inAppThread = new Types.ObjectId();
  const otherThread = new Types.ObjectId();
  const HEX = member.toHexString();

  beforeAll(async () => {
    dbName = `gogocash_parity_gather_${randomUUID().replaceAll('-', '')}`;
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName,
        monitorCommands: true,
      })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      commands.push({ name: event.commandName, db: event.databaseName });
    });

    const db = connection.db;
    await db.collection('users').insertMany([
      {
        _id: member,
        email: 'member@example.test',
        mycashback_linked_ids: [linkedMcb],
        lock_seq: new Int32(3),
      },
      { _id: other, email: 'other@example.test' },
    ]);
    await db
      .collection('usermycashbacks')
      .insertMany([{ _id: linkedMcb }, { _id: new Types.ObjectId() }]);
    await db.collection('points').insertMany([
      { user_id: member, point: new Int32(5) },
      { user_id: member, point: 2.5 },
      { user_id: other, point: new Int32(9) },
    ]);
    await db.collection('withdraws').insertMany([
      { user_id: member, status: 'pending' },
      { user_id: member, status: 'paid' },
      { user_id: HEX, status: 'pending' },
      { user_id: other, status: 'pending' },
    ]);
    await db.collection('conversions').insertMany([
      { user_id: member, conversion_status: 'pending' },
      { aff_sub1: `user_id:${HEX}`, conversion_status: 'rejected' },
      { user_id: other, conversion_status: 'approved' },
    ]);
    await db
      .collection('commerce_orders')
      .insertMany([{ user_id: HEX }, { user_id: member }]);
    await db.collection('gogosense_activation_events').insertMany([
      { user_id: HEX, source: 'shop_detail_manual' },
      { user_id: HEX, source: 'gogosense_detection' },
    ]);
    await db.collection('support_threads').insertMany([
      { _id: memberThread, gogocash_user_id: member, channel: 'line' },
      { _id: inAppThread, channel: 'in_app', channel_user_id: HEX },
      { _id: otherThread, gogocash_user_id: other, channel: 'line' },
    ]);
    await db
      .collection('support_messages')
      .insertMany([
        { thread_id: memberThread },
        { thread_id: inAppThread },
        { thread_id: otherThread },
      ]);
    await db.collection('withdraw_fee_coupons').insertMany([
      { assigned_user_id: member, source: 'daily_checkin' },
      { assigned_user_id: member, source: 'admin' },
    ]);
    await db
      .collection('quest_task_progress')
      .insertMany([
        { beneficiary_user_id: member },
        { beneficiary_user_id: other, referee_user_id: member },
      ]);
    await db.collection('referralpayouts').insertMany([
      { referrer_id: member, referee_id: other },
      { referrer_id: other, referee_id: member },
    ]);
    await db.collection('walletadjustments').insertOne({ user_id: member });
    await db
      .collection('gogopass_billing_events')
      .insertOne({ user_id: member });
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  it('gathers the member as raw BSON with the PDPA id types, sending no write command', async () => {
    const source = readOnlySource(connection.db, { maxTimeMS: 30_000 });

    commands.length = 0;
    const result = await gatherForUserRaw(source, HEX);
    const issued = commands.filter((command) => command.db === dbName);

    expect(result.user_present).toBe(true);
    const counts = Object.fromEntries(
      [...result.sections].map(([name, rows]) => [name, rows.length]),
    );
    expect(counts).toEqual({
      ...Object.fromEntries(
        RAW_GATHER_SECTIONS.map((section) => [section.name, 0]),
      ),
      users: 1,
      usermycashbacks: 1,
      points: 2,
      withdraws: 2,
      conversions: 2,
      commerce_orders: 1,
      'gogosense_activation_events:manual': 1,
      support_threads: 2,
      support_messages: 2,
      'withdraw_fee_coupons:daily_checkin': 1,
      quest_task_progress: 2,
      referralpayouts: 2,
      walletadjustments: 1,
      gogopass_billing_events: 1,
    });

    expect(issued.length).toBeGreaterThan(0);
    expect(
      issued.filter((command) => WRITE_COMMANDS.has(command.name)),
    ).toEqual([]);
    for (const command of issued) {
      expect(READ_COMMANDS).toContain(command.name);
    }
  });

  it('keeps an Int32 an Int32 in the raw bytes', async () => {
    const source = readOnlySource(connection.db, { maxTimeMS: 30_000 });
    const result = await gatherForUserRaw(source, member);

    const points = result.sections
      .get('points')
      .map((row) => BSON.deserialize(row, { promoteValues: false }));
    expect(
      points.map((doc) => (doc.point as { _bsontype?: string })._bsontype),
    ).toEqual(['Int32', 'Double']);
    const [user] = result.sections.get('users');
    expect(
      (
        BSON.deserialize(user, { promoteValues: false }).lock_seq as {
          _bsontype?: string;
        }
      )._bsontype,
    ).toBe('Int32');
  });

  it('reports a missing member as user_present:false with every section empty', async () => {
    const source = readOnlySource(connection.db, { maxTimeMS: 30_000 });
    const result = await gatherForUserRaw(source, new Types.ObjectId());

    expect(result.user_present).toBe(false);
    for (const rows of result.sections.values()) expect(rows).toEqual([]);
  });

  it('describes the gather with an HMAC id and counts only', async () => {
    const source = readOnlySource(connection.db, { maxTimeMS: 30_000 });
    const description = describeRawGather(
      await gatherForUserRaw(source, HEX),
      KEY,
    );

    expect(description.user).toBe(hmacId(KEY, member));
    const text = JSON.stringify(description);
    expect(text).not.toContain(HEX);
    expect(text).not.toContain('@example.test');
  });
});
