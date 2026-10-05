import { randomUUID } from 'node:crypto';

import mongoose, { type Connection, Types } from 'mongoose';

import { hmacId } from '../hmac-id';
import { readOnlySource } from '../read-only-source';
import {
  type BalanceSource,
  type PostFlipFinding,
  evaluatePostFlipInvariants,
  readHourlyInvariants,
  readMoneyInvariants,
} from './post-flip-invariants';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const KEY = Buffer.alloc(32, 3);
const NOW = new Date('2026-10-03T12:00:00.000Z');
const MINUTE = 60_000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

/** Commands that write or change schema; none may be sent by a monitor. */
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
const READ_COMMANDS = new Set(['find', 'aggregate', 'getMore', 'killCursors']);

/**
 * #3011 — the post-flip monitors against a real MongoDB. The unit spec runs
 * the readers over an in-memory stand-in; this one proves the server agrees
 * with it on the $group, $lookup and $convert semantics the checks rely on,
 * and that the monitors send no write command at all.
 */
describeWithMongo('post-flip invariant monitors real-Mongo contract', () => {
  let connection: Connection;
  let dbName: string;
  const commands: { name: string; db: string; pipeline?: unknown }[] = [];

  const alice = new Types.ObjectId();
  const bob = new Types.ObjectId();
  const carol = new Types.ObjectId();
  const ghost = new Types.ObjectId();
  const staleBroadcast = new Types.ObjectId();
  const ghostConversion = new Types.ObjectId();
  const ghostPoint = new Types.ObjectId();

  beforeAll(async () => {
    dbName = `gogocash_post_flip_${randomUUID().replaceAll('-', '')}`;
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName,
        monitorCommands: true,
      })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      commands.push({
        name: event.commandName,
        db: event.databaseName,
        pipeline: (event.command as { pipeline?: unknown }).pipeline,
      });
    });

    const db = connection.db;
    await db.collection('users').insertMany([
      { _id: alice, email: 'alice@example.test' },
      { _id: bob, email: 'bob@example.test' },
      { _id: carol, email: 'carol@example.test' },
    ]);
    await db.collection('withdraws').insertMany([
      { user_id: alice, authorization_slot_active: true, amount: 100 },
      { user_id: alice, authorization_slot_active: true, amount: 200 },
      { user_id: bob, solana_slot_active: true },
      { user_id: carol, withdraw_mode: 'manual', status: 'pending' },
      { user_id: carol, withdraw_mode: 'manual', status: 'paid' },
      {
        _id: staleBroadcast,
        user_id: bob,
        chain_record_state: 'broadcast',
        chain_record_broadcast_at: ago(120),
      },
      {
        user_id: bob,
        chain_record_state: 'broadcast',
        chain_record_broadcast_at: ago(5),
      },
    ]);
    await db.collection('conversions').insertMany([
      { user_id: alice, updatedAt: ago(1) },
      { user_id: bob.toHexString(), updatedAt: ago(2) },
      { aff_sub1: 'user_id:guest', updatedAt: ago(60) },
      { _id: ghostConversion, user_id: ghost, updatedAt: ago(180) },
    ]);
    await db.collection('points').insertMany([
      { user_id: alice, point: new mongoose.mongo.Int32(5) },
      { _id: ghostPoint, user_id: ghost, point: 10 },
    ]);
    await db
      .collection('withdrawmethods')
      .insertOne({ user_id: bob, account_no: '0012345678' });
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  it('reports the seeded violations as HMAC ids and counts, sending no write command', async () => {
    const balances: BalanceSource = {
      findNegativeBalances: async () => ({ count: 1, userIds: [bob] }),
    };
    const source = readOnlySource(connection.db, { maxTimeMS: 30_000 });

    commands.length = 0;
    const money = await readMoneyInvariants({
      source,
      hmacKey: KEY,
      balances,
      now: NOW,
      broadcastStaleAfterMs: 30 * MINUTE,
      postbacks: { received: 2, since: ago(15), until: NOW },
    });
    const hourly = await readHourlyInvariants({ source, hmacKey: KEY });
    const issued = commands.filter((command) => command.db === dbName);

    const findings = evaluatePostFlipInvariants(
      { ...money, ...hourly },
      {
        orphans: {
          conversions: 1,
          withdraws: 0,
          points: 0,
          withdrawmethods: 0,
        },
      },
    );
    const byCheck = (check: string): PostFlipFinding =>
      findings.find((entry) => entry.check === check);

    expect(
      findings
        .filter((entry) => entry.status === 'violation')
        .map((entry) => entry.check),
    ).toEqual([
      'negative_balance',
      'withdraw_active_slot:authorization',
      'stale_broadcast',
      'orphans:points',
    ]);
    expect(byCheck('negative_balance').ids).toEqual([hmacId(KEY, bob)]);
    expect(byCheck('withdraw_active_slot:authorization')).toMatchObject({
      count: 1,
      ids: [hmacId(KEY, alice)],
    });
    expect(byCheck('withdraw_active_slot:solana').status).toBe('ok');
    expect(byCheck('withdraw_active_slot:manual_pending').status).toBe('ok');
    expect(byCheck('stale_broadcast')).toMatchObject({
      count: 1,
      ids: [hmacId(KEY, staleBroadcast)],
    });
    expect(byCheck('postback_upsert_gap')).toMatchObject({
      status: 'ok',
      count: 0,
    });
    // A string user_id that spells an existing member is not an orphan.
    expect(byCheck('orphans:conversions')).toMatchObject({
      status: 'ok',
      count: 1,
      ids: [hmacId(KEY, ghostConversion)],
    });
    expect(byCheck('orphans:points')).toMatchObject({
      count: 1,
      ids: [hmacId(KEY, ghostPoint)],
    });
    expect(byCheck('orphans:withdraws').count).toBe(0);
    expect(byCheck('orphans:withdrawmethods').count).toBe(0);

    expect(issued.length).toBeGreaterThan(0);
    expect(
      issued.filter((command) => WRITE_COMMANDS.has(command.name)),
    ).toEqual([]);
    for (const command of issued) {
      expect(READ_COMMANDS).toContain(command.name);
      expect(JSON.stringify(command.pipeline ?? [])).not.toMatch(
        /"\$(out|merge)"/,
      );
    }

    const report = JSON.stringify(findings);
    expect(report).not.toMatch(/(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/i);
    expect(report).not.toContain('@example.test');
  });
});
