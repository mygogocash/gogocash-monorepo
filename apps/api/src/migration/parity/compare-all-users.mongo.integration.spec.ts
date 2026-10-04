import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import mongoose, { type Connection, Types } from 'mongoose';

import { parityAllUsersCli } from '../../../scripts/parity-all-users';
import { hmacId } from '../hmac-id';
import { readOnlySource } from '../read-only-source';
import {
  type ParitySide,
  type UserParity,
  compareAllUsers,
  mongoParitySide,
} from './compare-all-users';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const KEY = Buffer.alloc(32, 9);
const { Double, Int32 } = mongoose.mongo;

/** Commands that write or change schema; the run may send none. */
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

type Seen = {
  name: string;
  db: string;
  lsid: string | null;
  readConcern: { level?: string; atClusterTime?: unknown } | null;
};

/**
 * #3011 — the every-user parity run against a real replica set: two stores as
 * two databases, one copied exactly and one with four planted differences (an
 * Int32 that became a Double, a missing row, a row a join fan-out returns
 * twice, a missing member), read through snapshot sessions, plus the CLI end
 * to end. Synthetic data only; every database is dropped afterwards.
 */
describeWithMongo('compareAllUsers real-Mongo contract', () => {
  let connection: Connection;
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const DB = {
    source: `parity_all_src_${suffix}`,
    same: `parity_all_same_${suffix}`,
    planted: `parity_all_plant_${suffix}`,
    odd: `parity_all_odd_${suffix}`,
    extra: `parity_all_extra_${suffix}`,
  };
  const seen: Seen[] = [];
  const members = [1, 2, 3, 4, 5].map(
    (n) =>
      new Types.ObjectId(`64c0000000000000000000${String(n).padStart(2, '0')}`),
  );
  const hex = members.map((oid) => oid.toHexString());
  const rowId = (n: number, k: number) =>
    new Types.ObjectId(
      `64d00000000000000000${String(n).padStart(2, '0')}${String(k).padStart(2, '0')}`,
    );
  // Made in beforeAll, never at collection time: a skipped suite runs no
  // afterAll, so a directory made here would be left behind.
  let keyDir: string;
  let keyFile: string;

  function rows() {
    return {
      users: members.map((_id, i) => ({
        _id,
        email: `member${i + 1}@example.test`,
        lock_seq: new Int32(i + 1),
      })),
      points: members.flatMap((user_id, i) => [
        { _id: rowId(i + 1, 1), user_id, point: new Int32(5) },
        { _id: rowId(i + 1, 2), user_id, point: new Double(2.5) },
      ]),
      withdraws: members.map((user_id, i) => ({
        _id: rowId(i + 1, 3),
        user_id,
        status: 'pending',
        amount: new Double(120.5),
      })),
      walletadjustments: members.map((user_id, i) => ({
        _id: rowId(i + 1, 4),
        user_id,
        amount: new Int32(10),
      })),
    };
  }

  async function seed(
    dbName: string,
    edit?: (data: ReturnType<typeof rows>) => void,
  ) {
    const data = rows();
    edit?.(data);
    const db = connection.getClient().db(dbName);
    for (const [name, docs] of Object.entries(data)) {
      if (docs.length) await db.collection(name).insertMany(docs);
    }
    return db;
  }

  function uriFor(dbName: string): string {
    const url = new URL(mongoTestUri as string);
    url.pathname = `/${dbName}`;
    return url.toString();
  }

  function openSide(dbName: string): {
    side: ParitySide;
    end: () => Promise<void>;
  } {
    const session = connection.getClient().startSession({ snapshot: true });
    const source = readOnlySource(connection.getClient().db(dbName), {
      maxTimeMS: 30_000,
      session,
    });
    return {
      side: mongoParitySide(source, session),
      end: () => session.endSession(),
    };
  }

  async function compare(a: string, b: string) {
    const sideA = openSide(a);
    const sideB = openSide(b);
    const findings: UserParity[] = [];
    try {
      const summary = await compareAllUsers({
        a: sideA.side,
        b: sideB.side,
        hmacKey: KEY,
        pageSize: 2,
        concurrency: 3,
        onFinding: (finding) => findings.push(finding),
      });
      return { summary, findings };
    } finally {
      await sideA.end();
      await sideB.end();
    }
  }

  beforeAll(async () => {
    keyDir = mkdtempSync('/tmp/parity-all-users-it-');
    keyFile = join(keyDir, 'key');
    writeFileSync(keyFile, KEY.toString('hex'), { mode: 0o600 });
    connection = await mongoose
      .createConnection(mongoTestUri as string, { monitorCommands: true })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      const command = event.command as {
        lsid?: { id?: { toString(format: string): string } };
        readConcern?: Seen['readConcern'];
      };
      seen.push({
        name: event.commandName,
        db: event.databaseName,
        lsid: command.lsid?.id?.toString('hex') ?? null,
        readConcern: command.readConcern ?? null,
      });
    });

    await seed(DB.source);
    await seed(DB.same);
    const planted = await seed(DB.planted, (data) => {
      // 1: an Int32 that became a Double.
      data.points[0].point = new Double(5);
      // 2: a missing row.
      data.points.splice(2, 1);
      // 4: a missing member (its rows stay, its users row is gone).
      data.users.splice(3, 1);
      // 3: rows move behind a view below.
    });
    // 3: walletadjustments read through a view whose join fans member 3's row
    // out twice, as a Postgres gather with a bad join would.
    const fanout = planted.collection('walletadjustments');
    const stored = await fanout.find({}).toArray();
    await fanout.drop();
    await planted.collection('walletadjustments_rows').insertMany(stored);
    await planted
      .collection('walletadjustments_fanout')
      .insertMany([{ row_id: rowId(3, 4) }, { row_id: rowId(3, 4) }]);
    await planted.createCollection('walletadjustments', {
      viewOn: 'walletadjustments_rows',
      pipeline: [
        {
          $lookup: {
            from: 'walletadjustments_fanout',
            localField: '_id',
            foreignField: 'row_id',
            as: 'fanout',
          },
        },
        { $unwind: { path: '$fanout', preserveNullAndEmptyArrays: true } },
        { $unset: 'fanout' },
      ],
    });
    const odd = await seed(DB.odd);
    await odd
      .collection('users')
      .insertOne({ _id: 'legacy-string-id' } as never);
    // A sixth member no other store holds: its resume token names a member
    // the planted run never lists.
    const extra = await seed(DB.extra);
    await extra.collection('users').insertOne({
      _id: new Types.ObjectId('64c000000000000000000006'),
      email: 'member6@example.test',
      lock_seq: new Int32(6),
    });
  });

  afterAll(async () => {
    if (keyDir) rmSync(keyDir, { recursive: true, force: true });
    for (const name of Object.values(DB)) {
      await connection?.getClient().db(name).dropDatabase();
    }
    await connection?.close();
  });

  it('passes identical stores, every read in one snapshot per side and no write sent', async () => {
    seen.length = 0;
    const { summary, findings } = await compare(DB.source, DB.same);

    expect(findings).toEqual([]);
    expect(summary).toEqual(
      expect.objectContaining({
        equal: true,
        users_compared: 5,
        users_with_differences: 0,
        ungatherable_users: { a: 0, b: 0 },
        cursor: expect.stringMatching(
          new RegExp(`^${hmacId(KEY, hex[4])}\\.5\\.0\\.[0-9a-f]{16}$`),
        ),
      }),
    );
    expect(summary.snapshots.a).toMatch(/^atClusterTime \d+\.\d+$/);
    expect(summary.snapshots.b).toMatch(/^atClusterTime \d+\.\d+$/);

    for (const db of [DB.source, DB.same]) {
      const reads = seen.filter(
        (event) =>
          event.db === db &&
          (event.name === 'find' || event.name === 'aggregate'),
      );
      expect(reads.length).toBeGreaterThan(5 * 30);
      expect(new Set(reads.map((event) => event.lsid)).size).toBe(1);
      for (const event of reads) {
        expect(event.readConcern?.level).toBe('snapshot');
      }
      // The first read pins the time; every later read carries that one.
      const [first, ...later] = reads;
      expect(first.readConcern?.atClusterTime).toBeUndefined();
      const times = new Set(
        later.map((event) => String(event.readConcern?.atClusterTime)),
      );
      expect(times.size).toBe(1);
      expect([...times][0]).not.toBe('undefined');
    }
    expect(seen.filter((event) => WRITE_COMMANDS.has(event.name))).toEqual([]);
  });

  it('finds the four planted differences, value-free, members by HMAC only', async () => {
    const { summary, findings } = await compare(DB.source, DB.planted);

    expect(summary.equal).toBe(false);
    expect(summary.users_compared).toBe(5);
    expect(summary.users_with_differences).toBe(4);
    const byUser = new Map(findings.map((finding) => [finding.user, finding]));
    expect([...byUser.keys()]).toEqual(
      [0, 1, 2, 3].map((i) => hmacId(KEY, hex[i])),
    );

    expect(byUser.get(hmacId(KEY, hex[0])).sections).toEqual([
      expect.objectContaining({
        name: 'points',
        changed: 1,
        diffs: [{ path: 'point', kind: 'type', aType: 'int', bType: 'double' }],
      }),
    ]);
    expect(byUser.get(hmacId(KEY, hex[1])).sections).toEqual([
      expect.objectContaining({
        name: 'points',
        a_rows: 2,
        b_rows: 1,
        only_a: 1,
      }),
    ]);
    expect(byUser.get(hmacId(KEY, hex[2])).sections).toEqual([
      expect.objectContaining({
        name: 'walletadjustments',
        a_rows: 1,
        b_rows: 2,
        duplicate_b: 1,
        changed: 0,
      }),
    ]);
    const missing = byUser.get(hmacId(KEY, hex[3]));
    expect(missing.user_present).toEqual({ a: true, b: false });
    expect(missing.listed).toEqual({ a: true, b: false });
    expect(missing.sections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'users', only_a: 1 }),
      ]),
    );

    const text = JSON.stringify({ summary, findings });
    for (const id of hex) expect(text).not.toContain(id);
    expect(text).not.toContain('@example.test');
    expect(text).not.toContain('120.5');
  });

  it('counts a member whose _id is not an ObjectId as ungatherable and fails the run', async () => {
    const { summary } = await compare(DB.source, DB.odd);
    expect(summary.ungatherable_users).toEqual({ a: 0, b: 1 });
    expect(summary.users_with_differences).toBe(0);
    expect(summary.equal).toBe(false);
  });

  async function cli(target: string, extra: string[] = []) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await parityAllUsersCli({
      argv: ['--target=mongo', '--page-size=2', ...extra],
      env: {
        PARITY_MONGO_URI: uriFor(DB.source),
        PARITY_TARGET_MONGO_URI: uriFor(target),
        PARITY_HMAC_KEY_FILE: keyFile,
      },
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    return { code, lines: out.map((line) => JSON.parse(line)), out, err };
  }

  it('runs end to end from the CLI: exit 0 for identical stores, 3 for planted differences', async () => {
    const same = await cli(DB.same);
    expect(same.code).toBe(0);
    expect(same.lines[same.lines.length - 1]).toEqual(
      expect.objectContaining({
        type: 'summary',
        equal: true,
        users_compared: 5,
      }),
    );

    const planted = await cli(DB.planted);
    expect(planted.code).toBe(3);
    expect(planted.lines.filter((line) => line.type === 'user')).toHaveLength(
      4,
    );
    expect(planted.lines.filter((line) => line.type === 'page')).toHaveLength(
      3,
    );
    const printed = [...planted.out, ...planted.err].join('\n');
    for (const id of hex) expect(printed).not.toContain(id);
    expect(printed).not.toContain('@example.test');
    expect(printed).not.toContain(KEY.toString('hex'));
  });

  it('resumes from the CLI after a printed token, and differences before it still fail the run', async () => {
    const first = await cli(DB.planted);
    const token = first.lines.find((line) => line.type === 'page').cursor;
    expect(token.startsWith(`${hmacId(KEY, hex[1])}.2.2.`)).toBe(true);

    const resumed = await cli(DB.planted, [`--resume-after=${token}`]);

    expect(resumed.code).toBe(3);
    expect(resumed.lines[resumed.lines.length - 1]).toEqual(
      expect.objectContaining({
        type: 'summary',
        equal: false,
        resumed: true,
        prior: { users_compared: 2, users_with_differences: 2 },
        users_compared: 5,
        users_with_differences: 4,
      }),
    );
    // Members 1 and 2 are behind the token; 3 and 4 still differ.
    expect(resumed.lines.filter((line) => line.type === 'user')).toHaveLength(
      2,
    );

    // From the final token nothing is left to compare, and it still fails.
    const final = first.lines[first.lines.length - 1].cursor;
    const last = await cli(DB.planted, [`--resume-after=${final}`]);
    expect(last.code).toBe(3);
    expect(last.lines.filter((line) => line.type === 'user')).toEqual([]);
    expect(last.lines[last.lines.length - 1]).toEqual(
      expect.objectContaining({ equal: false, users_compared: 5 }),
    );

    // An equal store resumed from its final token stays equal.
    const same = await cli(DB.same);
    const sameFinal = same.lines[same.lines.length - 1].cursor;
    const sameLast = await cli(DB.same, [`--resume-after=${sameFinal}`]);
    expect(sameLast.code).toBe(0);
  });

  it('refuses a token no listed member matches with exit 2 and no resume hint', async () => {
    const extra = await cli(DB.extra);
    const afterSixth = extra.lines[extra.lines.length - 1].cursor;
    expect(
      afterSixth.startsWith(`${hmacId(KEY, '64c000000000000000000006')}.`),
    ).toBe(true);

    const { code, err } = await cli(DB.planted, [
      `--resume-after=${afterSixth}`,
    ]);

    expect(code).toBe(2);
    expect(err.join('\n')).toContain('PARITY_RESUME_CURSOR_NOT_FOUND');
    expect(err.join('\n')).not.toContain('resume with');
  });
});
