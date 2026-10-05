import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import mongoose, { type Connection, Types } from 'mongoose';

import { cutoverPrecheckCli } from '../../../scripts/cutover-precheck';
import { hmacId } from '../hmac-id';
import { readOnlySource } from '../read-only-source';
import {
  CUTOVER_LEASES,
  CUTOVER_OUTBOXES,
  type CutoverPrecheckResult,
  runCutoverPrecheck,
} from './precheck';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const KEY_HEX = 'ef'.repeat(32);
const KEY = Buffer.from(KEY_HEX, 'hex');
const MINUTE = 60_000;

/** Commands that write or change schema; none may be sent by the precheck. */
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

type Doc = Record<string, unknown>;

/** The test URI with `db` as its database path, for the CLI's own connection. */
function uriWithDatabase(uri: string, db: string): string {
  const match = /^(mongodb(?:\+srv)?:\/\/[^/?]+)(?:\/[^?]*)?(\?.*)?$/.exec(uri);
  if (!match) throw new Error('MONGO_TEST_URI is not a mongodb:// URI');
  return `${match[1]}/${db}${match[2] ?? ''}`;
}

/**
 * #3011 — the T-15 cutover precheck against a real MongoDB. The unit spec runs
 * the checks over an in-memory stand-in; this one proves the server agrees on
 * the semantics they rely on ($nin matching a missing status, $gt on a date
 * never matching a string or a missing field, $gte at the pause instant), that
 * one planted row fails exactly its own check, and that the precheck sends no
 * write command. The CLI runs end to end over its own connection.
 */
describeWithMongo('cutover precheck real-Mongo contract', () => {
  let connection: Connection;
  let dbName: string;
  let now: Date;
  let paused: Date;
  const commands: { name: string; db: string }[] = [];
  const dir = join('/tmp', `cutover-precheck-it-${randomUUID()}`);
  const keyFile = join(dir, 'key');
  /** The HMAC ids each row check must report, in `_id` order. */
  const expected = new Map<string, string[]>();

  const at = (offsetMs: number) => new Date(now.getTime() + offsetMs);
  const leaseCollection = (key: string) => key.slice(0, key.indexOf('.'));

  async function cli(
    database = dbName,
  ): Promise<{ code: number; out: Doc[]; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await cutoverPrecheckCli({
      argv: [`--ssv-paused-since=${paused.toISOString()}`],
      env: {
        CUTOVER_PRECHECK_MONGO_URI: uriWithDatabase(
          mongoTestUri as string,
          database,
        ),
        CUTOVER_PRECHECK_HMAC_KEY_FILE: keyFile,
      },
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      now: () => now,
    });
    return { code, out: out.map((line) => JSON.parse(line) as Doc), err };
  }

  beforeAll(async () => {
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(keyFile, `${KEY_HEX}\n`, { mode: 0o600 });
    dbName = `gogocash_cutover_precheck_${randomUUID().replaceAll('-', '')}`;
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName,
        monitorCommands: true,
      })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      commands.push({ name: event.commandName, db: event.databaseName });
    });
    // Whole milliseconds: BSON dates carry no finer precision.
    now = new Date(Math.floor(Date.now() / 1000) * 1000);
    paused = at(-20 * MINUTE);

    // Rows that look close to a violation but must not count.
    const db = connection.db;
    await db
      .collection('withdraws')
      .insertMany([
        { chain_record_state: 'recorded' },
        { chain_record_state: 'reserved' },
        { chain_record_state: 'failed' },
        { chain_record_lease_until: '2099-01-01T00:00:00Z' },
        { solana_claim_state: 'finalized', solana_lease_until: now },
        { solana_claim_state: 'needs_review' },
      ]);
    await db.collection('affiliate_mint_reservations').insertMany([
      {
        _id: 'reservation-live',
        status: 'reserved',
        lease_expires_at: at(MINUTE),
      },
      { _id: 'reservation-done', status: 'committed' },
    ] as unknown as Doc[]);
    await db.collection('rewarded_ad_permits').insertOne({
      status: 'issued',
      createdAt: new Date(paused.getTime() - 1),
    });
    await db
      .collection('spend_import_jobs')
      .insertMany([{ status: 'queued' }, { status: 'succeeded' }]);
    await db
      .collection('involve_tracking_liveness_runs')
      .insertMany([{ status: 'queued' }, { status: 'failed' }]);
    for (const outbox of Object.keys(CUTOVER_OUTBOXES)) {
      await db
        .collection(outbox)
        .insertMany([{ status: 'completed' }, { status: 'quarantined' }]);
    }
    for (const [key, lease] of Object.entries(CUTOVER_LEASES)) {
      if (lease.held !== 'expiry') continue;
      await db
        .collection(leaseCollection(key))
        .insertMany([
          { status: 'completed', [lease.field]: at(-1_000) },
          { status: 'completed', [lease.field]: now },
          { status: 'completed' },
        ]);
    }
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('fails store_present and exits 3 on an empty database, where every row check passes vacuously', async () => {
    // Mongo caps a database name at 63 characters.
    const empty = `gogocash_precheck_empty_${randomUUID().replaceAll('-', '')}`;
    const { code, out, err } = await cli(empty);

    expect(err.join('\n')).toContain(`/${empty} (read-only)`);
    expect(code).toBe(3);
    const checks = out.filter((line) => line.type === 'check');
    expect(checks[0]).toEqual({
      type: 'check',
      check: 'store_present',
      status: 'FAIL',
      count: 0,
      ids: [],
      reason: 'STORE_EMPTY',
    });
    for (const line of checks.slice(1)) {
      expect(line.status).toBe(
        line.check === 'hold_canary' ? 'SKIPPED' : 'PASS',
      );
    }
    expect(out[out.length - 1]).toMatchObject({
      type: 'summary',
      fail: 1,
      ok: false,
    });
    // Reads never create a database.
    const { databases } = await connection.db.admin().listDatabases();
    expect(databases.map((entry) => entry.name)).not.toContain(empty);
  });

  it('passes every row check on a quiet store, end to end through the CLI', async () => {
    const { code, out, err } = await cli();

    expect(err.join('\n')).toContain(`/${dbName} (read-only)`);
    expect(code).toBe(0);
    const checks = out.filter((line) => line.type === 'check');
    expect(checks.length).toBeGreaterThan(1);
    for (const line of checks) {
      expect(line.status).toBe(
        line.check === 'hold_canary' ? 'SKIPPED' : 'PASS',
      );
    }
    expect(out[out.length - 1]).toMatchObject({
      type: 'summary',
      fail: 0,
      ok: true,
    });
  });

  it('fails each row check on its own planted row, sending no write command', async () => {
    const db = connection.db;
    const plant = async (check: string, collection: string, doc: Doc) => {
      const id = (doc._id as string | undefined) ?? new Types.ObjectId();
      await db
        .collection(collection)
        .insertOne({ ...doc, _id: id } as unknown as Doc);
      expected.set(check, [...(expected.get(check) ?? []), hmacId(KEY, id)]);
      return id;
    };
    await plant('withdrawals_broadcast:chain_record', 'withdraws', {
      chain_record_state: 'broadcast',
    });
    // Outcome unknown: the process may have sent the transaction before it
    // marked the row broadcast, and the stale lease is never taken over.
    await plant('withdrawals_broadcast:chain_record', 'withdraws', {
      status: 'pending',
      chain_record_state: 'processing',
      chain_record_lease_until: at(-MINUTE),
      flag_reason: 'chain_record_broadcast_unknown',
    });
    await plant('withdrawals_broadcast:solana', 'withdraws', {
      solana_claim_state: 'sending',
    });
    await plant(
      'reservations_provider_started',
      'affiliate_mint_reservations',
      {
        _id: 'reservation-stuck',
        status: 'provider_started',
        lease_expires_at: at(-60 * MINUTE),
      },
    );
    for (const outbox of Object.keys(CUTOVER_OUTBOXES)) {
      // No status at all: still not drained. Its live lease is held.
      const id = await plant(`outbox_drained:${outbox}`, outbox, {
        lease_expires_at: at(MINUTE),
      });
      expected.set(`lease_free:${outbox}.lease_expires_at`, [hmacId(KEY, id)]);
    }
    for (const [key, lease] of Object.entries(CUTOVER_LEASES)) {
      if (expected.has(`lease_free:${key}`)) continue;
      await plant(
        `lease_free:${key}`,
        leaseCollection(key),
        lease.held === 'running'
          ? { [lease.field]: 'running' }
          : { status: 'completed', [lease.field]: at(MINUTE) },
      );
    }
    await plant('ssv_issuance_paused', 'rewarded_ad_permits', {
      status: 'issued',
      createdAt: paused,
    });

    commands.length = 0;
    const report = await runCutoverPrecheck({
      source: readOnlySource(db, { maxTimeMS: 30_000 }),
      hmacKey: KEY,
      now,
      ssvPausedSince: paused,
    });

    expect(report[0]).toEqual({
      check: 'store_present',
      status: 'PASS',
      count: 0,
      ids: [],
    });
    const rows = report.filter(
      (result) =>
        result.check !== 'store_present' && result.check !== 'hold_canary',
    );
    expect(rows.map((result) => result.check).sort()).toEqual(
      [...expected.keys()].sort(),
    );
    expect(expected.get('withdrawals_broadcast:chain_record')).toHaveLength(2);
    for (const result of rows) {
      const ids = expected.get(result.check) as string[];
      expect(result).toEqual<CutoverPrecheckResult>({
        check: result.check,
        status: 'FAIL',
        count: ids.length,
        ids,
      });
    }
    expect(report[report.length - 1]).toMatchObject({
      check: 'hold_canary',
      status: 'SKIPPED',
    });

    const sent = commands.filter((command) => command.db === dbName);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((command) => WRITE_COMMANDS.has(command.name))).toEqual(
      [],
    );
    expect(sent.filter((command) => !READ_COMMANDS.has(command.name))).toEqual(
      [],
    );
  });

  it('exits 3 through the CLI on the same rows, with the same HMAC ids', async () => {
    const { code, out } = await cli();

    expect(code).toBe(3);
    for (const line of out.filter((entry) => entry.type === 'check')) {
      if (line.check === 'hold_canary' || line.check === 'store_present') {
        continue;
      }
      const ids = expected.get(line.check as string) as string[];
      expect(line).toEqual({
        type: 'check',
        check: line.check,
        status: 'FAIL',
        count: ids.length,
        ids,
      });
    }
    expect(out[out.length - 1]).toMatchObject({
      type: 'summary',
      fail: expected.size,
      ok: false,
    });
  });
});
