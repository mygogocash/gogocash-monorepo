import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { UnsafeStateError } from '../../scripts/minimise-usermycashbacks';
import {
  mongoHashReads,
  mongoHashWrites,
  parseHashOptions,
  runHashMigration,
  type HashReads,
  type HashWrites,
} from '../../scripts/migrate-mycashback-buyer-id-hash';
import {
  HASHED_BUYER_ID_REGEX,
  LOOK_ALIKE_BUYER_ID_REGEX,
  OTHER_PREFIX_BUYER_ID_REGEX,
  PLAIN_BUYER_ID_REGEX,
  TMN_PREFIXED_BUYER_ID_REGEX,
  classifyBuyerId,
  hashBuyerId,
} from '../../scripts/mycashback-buyer-id-hash';
import {
  buildLegacyRewardReconciliationPlan,
  type LegacyRewardReconciliationSnapshot,
} from '../tasks/legacy-reward-reconciliation';
import { MongoLegacyRewardReconciliationStore } from '../tasks/legacy-reward-reconciliation.mongo';
import {
  QuestConversionLifecycleService,
  conversionLifecyclePayloadHash,
} from '../quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from '../quest-task-engine/schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from '../quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from '../quest-task-engine/schemas/quest-outbox.schema';
import { UserMyCashbackSchema } from '../user/schemas/user-my-cashback.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';

/**
 * #2229 decision 1 on a REAL replica set. The unit specs prove the decisions with
 * in-memory ports; this proves what Mongo makes of them: that a buyer and its
 * conversions move in one transaction that rolls back, that the unique index
 * stops a clash, that the server's regex engine agrees with the JavaScript
 * classifier (a trailing newline included), and, above all, that the reward
 * reconciler's own reader finds the same buyers and users after the migration as
 * before.
 *
 * Most expectations below come from how a fixture was BUILT: the counts, which
 * ids end as hashes, which documents stay byte for byte as they were. Two do
 * not, and say so. The engine-agreement test below derives its expectation for
 * each sample from `classifyBuyerId`, and `expectedAfter` calls `hashBuyerId`.
 * Neither is circular: the helper spec pins `classifyBuyerId` sample by sample
 * and `hashBuyerId` by known answers from a second implementation, both without
 * a server. What only a server can say is whether its regex engine and its
 * transactions agree with them, and that is what this file adds.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica
 * set, like the other *.mongo.spec.ts suites (CI sets none). Run it with
 * `npm run test:mongo -w gogocash-api -- src/pdpa/migrate-mycashback-buyer-id-hash.mongo.spec.ts`.
 * It runs in its own database, dropped in afterAll, and touches nothing else.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const { ObjectId } = mongoose.Types;

const KEY = Buffer.from('0123456789abcdef'.repeat(4), 'hex');
const NOW = new Date('2026-11-20T00:00:00.000Z');
const OLD = new Date('2025-01-01T00:00:00.000Z');
const hex = (n: number) => (0xa1b2c3 * 4096 + n).toString(16).padStart(24, '0');
const phoneId = (n: number) => `tmn.0812345${String(n).padStart(3, '0')}`;
const H = (n: number) => hashBuyerId(KEY, phoneId(n));
const MEMBER_SUB = 'user_id:65a1b2c3d4e5f60718293a4b';
/** The name the server gives `ConversionSchema.index({ aff_sub1: 1, conversion_status: 1 })`. */
const AFF_SUB1_INDEX = 'aff_sub1_1_conversion_status_1';
// Code points, never escapes or the characters themselves: an editor can turn
// either into an invisible character that no reviewer can see.
const ch = (code: number) => String.fromCharCode(code);
const NBSP = ch(0x00a0);
const BOM = ch(0xfeff);
const THAI_DIGITS = Array.from({ length: 10 }, (_, n) => ch(0x0e50 + n)).join(
  '',
);
const FULL_WIDTH_DIGITS = Array.from({ length: 10 }, (_, n) =>
  ch(0xff10 + n),
).join('');

type Doc = Record<string, unknown>;

const rowOf = (n: number, buyerId: string, extra: Doc = {}): Doc => ({
  _id: new ObjectId(hex(n)),
  buyerId,
  buyerToken: `TOKEN-${n}`,
  phoneNumber: `+6680000${n}`,
  firstName: `First${n}`,
  balance: [{ amount: 0, currency: 'THB' }],
  createdAt: new Date('2020-01-01T00:00:00Z'),
  updatedAt: new Date('2021-02-03T04:05:06Z'),
  ...extra,
});

const conversionOf = (n: number, affSub1: string, extra: Doc = {}): Doc => ({
  _id: new ObjectId(hex(1000 + n)),
  conversion_id: 9000 + n,
  aff_sub1: affSub1,
  conversion_status: 'approved',
  offer_name: 'merchant',
  currency: 'THB',
  sale_amount: 120,
  payout: 5,
  datetime_conversion: OLD,
  createdAt: OLD,
  updatedAt: OLD,
  lifecycle_payload_hash: `payload-hash-${n}`,
  raw: { kept: true },
  ...extra,
});

// Buyers 1 to 3 have conversions (buyer 1 is linked to a member; the conversion
// of 99 has no row at all); the rest do not. Rows 4 to 6 must be left alone.
const ROWS = (): Doc[] => [
  rowOf(1, phoneId(1)),
  rowOf(2, phoneId(2), { balance: [{ amount: 40, currency: 'THB' }] }),
  rowOf(3, phoneId(3)),
  rowOf(4, H(4)),
  rowOf(5, 'abc.0812345005'),
  rowOf(6, MEMBER_SUB),
  ...Array.from({ length: 25 }, (_, i) => rowOf(20 + i, phoneId(20 + i))),
];
const CONVERSIONS = (): Doc[] => [
  conversionOf(1, phoneId(1)),
  conversionOf(2, phoneId(1)),
  conversionOf(3, phoneId(2)),
  conversionOf(4, phoneId(99)),
  conversionOf(5, MEMBER_SUB),
  conversionOf(6, H(4)),
];
const PLAIN_IDS = [
  1,
  2,
  3,
  99,
  ...Array.from({ length: 25 }, (_, i) => 20 + i),
];

/** What a stored document must look like after a complete apply: its one id field, and nothing else. */
function expectedAfter(original: Doc, field: 'buyerId' | 'aff_sub1'): Doc {
  const mapped = new Map(PLAIN_IDS.map((n) => [phoneId(n), H(n)]));
  const value = original[field];
  const after: Doc = {
    ...original,
    [field]: typeof value === 'string' ? (mapped.get(value) ?? value) : value,
  };
  // conversions.raw holds the postback's own query, so the id can sit there too,
  // under `aff_sub1` or `aff_sub`: each key that holds a plain id moves with it.
  // Any other shape of raw (missing, null, text, a list) is left as it was.
  const raw = original.raw;
  if (
    field === 'aff_sub1' &&
    typeof raw === 'object' &&
    raw !== null &&
    !Array.isArray(raw)
  ) {
    const moved: Doc = { ...(raw as Doc) };
    for (const key of ['aff_sub1', 'aff_sub']) {
      const copy = moved[key];
      if (typeof copy === 'string' && mapped.has(copy)) {
        moved[key] = mapped.get(copy);
      }
    }
    after.raw = moved;
  }
  return after;
}

// The same spellings the helper spec pins on the JavaScript side.
const SAMPLES: string[] = [
  'tmn.0812345678',
  'tmn.66812345678',
  'tmn.0',
  `tmn.${'7'.repeat(31)}`,
  `tmn.${'7'.repeat(32)}`,
  `tmn.${'7'.repeat(33)}`,
  'abc.0812345678',
  'TMN.0812345678',
  'Tmn.0812345678',
  ' tmn.0812345678',
  'tmn.0812345678 ',
  '\ttmn.0812345678\n',
  'tmn.0812345678\n',
  // White space only JavaScript's `\s` knows. The reconciler trims these, so each
  // joins a phone id there; the server must count each as a look-alike too.
  `${NBSP}tmn.0812345678`,
  `tmn.0812345678${NBSP}`,
  `${BOM}tmn.0812345678`,
  `tmn.0812345678${ch(0x2028)}`,
  `${ch(0x3000)}tmn.0812345678`,
  `${ch(0x0b)}tmn.0812345678${ch(0x0c)}`,
  `${NBSP}TMN.0812345678${ch(0x2029)}`,
  `${NBSP}tmn.${'7'.repeat(32)}${NBSP}`,
  // Not white space to JavaScript, so not padding: no reader trims them.
  `${ch(0x200b)}tmn.0812345678`,
  `${ch(0x180e)}tmn.0812345678`,
  `${ch(0x0085)}tmn.0812345678`,
  // Begin like a phone id and are none.
  'tmnx.0812345678',
  'tmn.',
  'tmn.abc',
  'tmn.0812345678x',
  'tmn.081 2345678',
  'tmn.081-234-5678',
  'tmn.+66812345678',
  `tmn.${THAI_DIGITS}`,
  `tmn.${FULL_WIDTH_DIGITS}`,
  ` TMN.0812345678x ${NBSP}`,
  'tmn-0812345678',
  'user_id:65a1b2c3d4e5f60718293a4b',
  '65a1b2c3d4e5f60718293a4b',
];

suite('migrate-mycashback-buyer-id-hash on a real Mongo (#2229)', () => {
  jest.setTimeout(120_000);

  const database = `hashmig_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let db: mongoose.mongo.Db;

  const rows = () => db.collection('usermycashbacks');
  const conversions = () => db.collection('conversions');
  const users = () => db.collection('users');
  const quarantine = () => db.collection('quest_conversion_quarantine');
  const snapshotOf = async () => ({
    rows: await rows().find({}).sort({ _id: 1 }).toArray(),
    conversions: await conversions().find({}).sort({ _id: 1 }).toArray(),
  });

  async function reset(extraRows: Doc[] = [], extraConversions: Doc[] = []) {
    await rows().deleteMany({});
    await conversions().deleteMany({});
    await users().deleteMany({});
    await quarantine().deleteMany({});
    await rows().insertMany([...ROWS(), ...extraRows]);
    await conversions().insertMany([...CONVERSIONS(), ...extraConversions]);
    // Buyer 1 linked a GoGoCash account.
    await users().insertOne({
      email: 'member@example.test',
      mycashback_linked_ids: [new ObjectId(hex(1))],
    });
  }

  const options = (extra: Record<string, unknown> = {}) => ({
    ...parseHashOptions(['--apply']),
    sleepMs: 0,
    ...extra,
  });
  const dryOptions = (extra: Record<string, unknown> = {}) => ({
    ...parseHashOptions([]),
    sleepMs: 0,
    ...extra,
  });
  const apply = (
    extra: Record<string, unknown> = {},
    ports: { reads?: HashReads; writes?: HashWrites } = {},
  ) =>
    runHashMigration({
      reads: ports.reads ?? mongoHashReads(db),
      writes: ports.writes ?? mongoHashWrites(db),
      options: options(extra),
      key: KEY,
      now: NOW,
    });
  const dry = (extra: Record<string, unknown> = {}) =>
    runHashMigration({
      reads: mongoHashReads(db),
      writes: null,
      options: dryOptions(extra),
      key: null,
      now: NOW,
    });

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    db = connection.db!;
    // The unique index, taken from the real schema so the spec fails if that
    // definition ever changes.
    const found = UserMyCashbackSchema.indexes().find(
      ([key]) => Object.keys(key).join() === 'buyerId',
    );
    expect(found).toBeDefined();
    const [key, indexOptions] = found!;
    expect(indexOptions).toMatchObject({ unique: true });
    await rows().createIndex(
      key as mongoose.mongo.IndexSpecification,
      { ...indexOptions } as mongoose.mongo.CreateIndexesOptions,
    );
    // The index every per-buyer update needs (production has none yet), taken from
    // the real schema for the same reason.
    const affSub1 = ConversionSchema.indexes().find(
      ([indexKey]) =>
        Object.keys(indexKey).join() === 'aff_sub1,conversion_status',
    );
    expect(affSub1).toBeDefined();
    await conversions().createIndex(
      affSub1![0] as mongoose.mongo.IndexSpecification,
      { ...affSub1![1] } as mongoose.mongo.CreateIndexesOptions,
    );
  });

  beforeEach(() => reset());

  afterAll(async () => {
    await db?.dropDatabase();
    await connection?.close();
  });

  it('given the preflight > then this server is a replica set with the unique index and the aff_sub1 index, and the preflight sees all three', async () => {
    expect(await mongoHashReads(db).preflight()).toEqual({
      replica_set: true,
      buyer_id_unique_index: true,
      conversions_aff_sub1_index: true,
    });
  });

  it('given a dry run over the fixture > then every stored document is unchanged and the counts match how it was built', async () => {
    const before = await snapshotOf();
    const report = await dry();
    expect(await snapshotOf()).toEqual(before);
    expect(report).toMatchObject({
      mode: 'dry-run',
      complete: true,
      before: {
        usermycashbacks: {
          scanned: ROWS().length,
          // buyers 1 to 3 and the 25 with no conversion
          plain: 28,
          hashed: 1,
          other_prefix: 1,
          look_alike: 0,
          tmn_other: 0,
          other: 1,
        },
        conversions: {
          // c1, c2, c3 and the one with no row
          plain_rows: 4,
          plain_values: 3,
          hashed_rows: 1,
          look_alike_rows: 0,
          tmn_other_rows: 0,
          plain_rows_recent: 0,
          newest_plain_activity: '2025-01-01',
        },
      },
      // Four ids in conversions (three plain, one hashed); three of them have a row.
      join: { before: { values: 4, matched: 3 }, after: null },
      would_rewrite: { rows: 28, conversion_values: 3, conversion_rows: 4 },
      ok: true,
      problems: [],
    });
  });

  it.each([7, 1000])(
    'given apply in batches of %s > then each document ends exactly as it was built to: its id replaced by the hash, every other field and updatedAt untouched',
    async (batchSize) => {
      const before = await snapshotOf();
      const report = await apply({ batchSize });
      const after = await snapshotOf();

      expect(after.rows).toEqual(
        before.rows.map((row) => expectedAfter(row, 'buyerId')),
      );
      expect(after.conversions).toEqual(
        before.conversions.map((conv) => expectedAfter(conv, 'aff_sub1')),
      );
      expect(report).toMatchObject({
        mode: 'apply',
        complete: true,
        rewritten: { rows: 28, conversion_rows: 4, buyers_in_one_step: 3 },
        skipped_changed_rows: 0,
        after: {
          usermycashbacks: { plain: 0, hashed: 29, other_prefix: 1, other: 1 },
          conversions: { plain_rows: 0, hashed_rows: 5 },
        },
        join: {
          before: { values: 4, matched: 3 },
          after: { values: 4, matched: 3 },
        },
        ok: true,
        problems: [],
      });
    },
  );

  it('given a second apply over the first > then not one stored byte changes', async () => {
    await apply({ batchSize: 5 });
    const settled = await snapshotOf();
    const second = await apply({ batchSize: 5 });
    expect(await snapshotOf()).toEqual(settled);
    expect(second).toMatchObject({
      complete: true,
      rewritten: { rows: 0, conversion_rows: 0, buyers_in_one_step: 0 },
      would_rewrite: { rows: 0, conversion_values: 0, conversion_rows: 0 },
      ok: true,
    });
  });

  describe('the reward join, read by the reconciler itself', () => {
    const planCounts = (snapshot: LegacyRewardReconciliationSnapshot) =>
      buildLegacyRewardReconciliationPlan(snapshot, NOW).counts;

    it('given the migration > then the reconciler resolves the same buyer to the same member, and plans the same exclusions, as before', async () => {
      // The store takes the top-level `mongodb` package's `Db`, and this one comes
      // from the copy nested in mongoose: the same class at run time, two
      // declarations of a private property for the compiler.
      const store = new MongoLegacyRewardReconciliationStore(
        db as unknown as ConstructorParameters<
          typeof MongoLegacyRewardReconciliationStore
        >[0],
      );
      const before = await store.readSnapshot();
      await apply();
      const after = await store.readSnapshot();

      const member = (
        await users().findOne({ email: 'member@example.test' })
      )?._id.toHexString();
      // Buyer 1 is the one linked buyer, under its old id and under its hash.
      expect(before.myCashbackLinks).toEqual([
        { buyer_id: phoneId(1), user_id: member },
      ]);
      expect(after.myCashbackLinks).toEqual([
        { buyer_id: H(1), user_id: member },
      ]);
      expect(after.conversions.map((conv) => conv.aff_sub1)).toEqual([
        H(1),
        H(1),
        H(2),
        H(99),
        MEMBER_SUB,
        H(4),
      ]);
      // And the planner, which only reads that snapshot: the approved purchases of
      // buyers 2, 99 and 4 belong to no member (4 is the row whose id is already
      // a hash in the fixture), so three are excluded, before and after alike. A
      // hashed id that stopped being recognised as MyCashback would change this.
      expect(planCounts(before).mycashback_conversions_excluded).toBe(3);
      expect(planCounts(after)).toEqual(planCounts(before));
      expect(
        buildLegacyRewardReconciliationPlan(after, NOW).quarantine,
      ).toEqual(buildLegacyRewardReconciliationPlan(before, NOW).quarantine);
    });
  });

  /**
   * A db whose conversions collection fails its `updateMany`, as a server fault
   * would: `instead` throws without writing, `after` runs the real write inside
   * the transaction and THEN throws, as a dropped connection after the write
   * would.
   */
  const faulty = (
    target: mongoose.mongo.Db,
    when: 'instead' | 'after' = 'instead',
  ): mongoose.mongo.Db =>
    new Proxy(target, {
      get(t, prop) {
        if (prop === 'collection') {
          return (name: string) => {
            const collection = t.collection(name);
            if (name !== 'conversions') return collection;
            return new Proxy(collection, {
              get(c, cprop) {
                if (cprop === 'updateMany') {
                  return async (...args: unknown[]) => {
                    if (when === 'after') {
                      await (
                        c.updateMany as unknown as (
                          ...a: unknown[]
                        ) => Promise<unknown>
                      ).apply(c, args);
                    }
                    throw Object.assign(new Error('injected fault'), {
                      name: 'InjectedFault',
                    });
                  };
                }
                const value = Reflect.get(c, cprop);
                return typeof value === 'function' ? value.bind(c) : value;
              },
            });
          };
        }
        const value = Reflect.get(t, prop);
        return typeof value === 'function' ? value.bind(t) : value;
      },
    });

  describe('one buyer, one transaction', () => {
    it('given the conversions write fails after the row write succeeded > then the server rolls the row back too, so the buyer is never half done', async () => {
      const before = await snapshotOf();
      await expect(
        mongoHashWrites(faulty(db)).hashBuyer(phoneId(1), H(1), []),
      ).rejects.toThrow('injected fault');
      expect(await snapshotOf()).toEqual(before);
      // The row really was written inside the transaction before the fault.
      expect(await rows().countDocuments({ buyerId: phoneId(1) })).toBe(1);
      expect(await rows().countDocuments({ buyerId: H(1) })).toBe(0);
    });

    it('given the conversions write has already succeeded and the call then fails > then the server rolls both collections back, so the conversions were written inside the transaction', async () => {
      const before = await snapshotOf();
      await expect(
        mongoHashWrites(faulty(db, 'after')).hashBuyer(phoneId(1), H(1), []),
      ).rejects.toThrow('injected fault');
      // Had the conversions write run outside the transaction it would have stayed.
      expect(await snapshotOf()).toEqual(before);
      expect(await conversions().countDocuments({ aff_sub1: phoneId(1) })).toBe(
        2,
      );
      expect(await conversions().countDocuments({ aff_sub1: H(1) })).toBe(0);
    });

    it('given a whole run on that faulty server > then it stops with the error name, leaves the join whole, and a rerun on a good one finishes', async () => {
      const report = await apply({}, { writes: mongoHashWrites(faulty(db)) });
      expect(report.complete).toBe(false);
      expect(report.ok).toBe(false);
      expect(report.problems.join(' ')).toMatch(/InjectedFault/);
      expect(report.join.after).toEqual(report.join.before);
      const rerun = await apply();
      expect(rerun).toMatchObject({ complete: true, ok: true });
      expect((await snapshotOf()).rows.map((row) => row.buyerId)).toEqual(
        (await snapshotOf()).rows.map(
          (row) => expectedAfter(row, 'buyerId').buyerId,
        ),
      );
    });

    it('given the hashed id is already taken by another row > then the unique index refuses the write, the conversions stay as they were, and the run stops without printing a value', async () => {
      // An adversarial row that already holds buyer 1's hash.
      await rows().insertOne(rowOf(60, H(1)));
      const before = await snapshotOf();
      const report = await apply();
      expect(report.complete).toBe(false);
      expect(report.ok).toBe(false);
      expect(report.problems.join(' ')).toMatch(/MongoServerError/);
      const text = JSON.stringify(report);
      expect(text).not.toMatch(/0812345/);
      expect(text).not.toContain('E11000');
      expect(text).not.toContain('dup key');
      // Buyer 1's row and both of its conversions are exactly as they were.
      const after = await snapshotOf();
      for (const id of [hex(1), hex(1001), hex(1002)]) {
        expect(
          after.rows
            .concat(after.conversions)
            .find((d) => String(d._id) === id),
        ).toEqual(
          before.rows
            .concat(before.conversions)
            .find((d) => String(d._id) === id),
        );
      }
    });
  });

  describe('the copies in conversions.raw', () => {
    // A postback stores its whole query in `raw`, and the top-level aff_sub1 is the
    // query's `aff_sub` if it has one, else its `aff_sub1`: the id can sit in raw
    // under either key, and under the other key too when both arrive. raw IS read
    // (the Transactions detail returns the whole stored conversion), so a plain
    // copy beside the hash would put a phone next to what names its buyer.
    const RAW_CONVERSIONS = (): Doc[] => [
      conversionOf(80, phoneId(1), {
        raw: { aff_sub1: phoneId(1), source: 'involve_postback' },
      }),
      conversionOf(81, phoneId(1), {
        raw: { aff_sub: phoneId(1), aff_sub1: phoneId(1), kept: 1 },
      }),
      // A different key holds something else: not this buyer's copy.
      conversionOf(82, phoneId(1), { raw: { aff_sub1: MEMBER_SUB } }),
      // Raw holds buyer 2's id where the top-level field holds a member.
      conversionOf(83, MEMBER_SUB, {
        raw: { aff_sub: MEMBER_SUB, aff_sub1: phoneId(2) },
      }),
      // Buyer 20's id is ONLY in raw: no conversion carries it up top, and its row
      // has no conversion of its own, so only the union finds it as a buyer.
      conversionOf(84, MEMBER_SUB, { raw: { aff_sub1: phoneId(20), kept: 2 } }),
      // Shapes of raw that hold no key at all, on a conversion that does move.
      conversionOf(85, phoneId(1), { raw: ['x'] }),
      conversionOf(86, phoneId(1), { raw: 'text' }),
      conversionOf(87, phoneId(1), { raw: null }),
    ];

    it('given plain copies in raw > then the dry run counts them under each key and promises exactly what the apply then does', async () => {
      await reset([], RAW_CONVERSIONS());
      const dryReport = await dry();
      expect(dryReport.before.conversions).toMatchObject({
        // 80, 81, 83 and 84 under aff_sub1; 81 under aff_sub
        raw_aff_sub1_plain_rows: 4,
        raw_aff_sub_plain_rows: 1,
      });
      expect(dryReport.would_rewrite.raw_copies).toBe(5);
      const report = await apply();
      expect(report.rewritten.raw_copies).toBe(5);
      expect(report.after?.conversions).toMatchObject({
        plain_rows: 0,
        raw_aff_sub1_plain_rows: 0,
        raw_aff_sub_plain_rows: 0,
      });
      expect(report.problems).toEqual([]);
      expect(report.ok).toBe(true);
    });

    it('given plain copies in raw > then every stored document ends exactly as it was built to: each plain copy replaced by the hash of its own id, nothing else in raw touched, and no raw created or reshaped', async () => {
      await reset([], RAW_CONVERSIONS());
      const before = await snapshotOf();
      await apply();
      const after = await snapshotOf();
      expect(after.rows).toEqual(
        before.rows.map((row) => expectedAfter(row, 'buyerId')),
      );
      expect(after.conversions).toEqual(
        before.conversions.map((conv) => expectedAfter(conv, 'aff_sub1')),
      );
      // Spelled out for the cases that matter, so the helper is not its own proof.
      const byId = (n: number) =>
        after.conversions.find((doc) => String(doc._id) === hex(1000 + n));
      expect(byId(80)?.raw).toEqual({
        aff_sub1: H(1),
        source: 'involve_postback',
      });
      expect(byId(81)?.raw).toEqual({ aff_sub: H(1), aff_sub1: H(1), kept: 1 });
      expect(byId(82)?.raw).toEqual({ aff_sub1: MEMBER_SUB });
      expect(byId(83)?.aff_sub1).toBe(MEMBER_SUB);
      expect(byId(83)?.raw).toEqual({ aff_sub: MEMBER_SUB, aff_sub1: H(2) });
      expect(byId(84)?.raw).toEqual({ aff_sub1: H(20), kept: 2 });
      expect(byId(85)?.raw).toEqual(['x']);
      expect(byId(86)?.raw).toBe('text');
      expect(byId(87)?.raw).toBeNull();
      expect(byId(85)?.aff_sub1).toBe(H(1));
    });

    it('given a plain id only raw holds > then its row is rewritten with its raw copy in one step, as a buyer of its own', async () => {
      await reset([], RAW_CONVERSIONS());
      const writes = mongoHashWrites(db);
      const buyers: string[] = [];
      const spy: HashWrites = {
        ...writes,
        hashBuyer: async (plain, hashed, rawCopyIds) => {
          buyers.push(plain);
          return writes.hashBuyer(plain, hashed, rawCopyIds);
        },
      };
      await apply({}, { writes: spy });
      expect(buyers).toContain(phoneId(20));
      expect(await rows().countDocuments({ buyerId: H(20) })).toBe(1);
    });

    it.each([2, 3])(
      'given the call after write number %s of the buyer step fails > then the server rolls back the row, the top-level ids AND the raw copies, so no plain copy is ever left beside a hash',
      async (failAfter) => {
        await reset([], RAW_CONVERSIONS());
        const before = await snapshotOf();
        let seen = 0;
        const faultyAfter = new Proxy(db, {
          get(target, prop) {
            if (prop === 'collection') {
              return (name: string) => {
                const collection = target.collection(name);
                if (name !== 'conversions') return collection;
                return new Proxy(collection, {
                  get(c, cprop) {
                    if (cprop === 'updateMany') {
                      return async (...args: unknown[]) => {
                        const result = await (
                          c.updateMany as unknown as (
                            ...a: unknown[]
                          ) => Promise<unknown>
                        ).apply(c, args);
                        seen += 1;
                        if (seen === failAfter) {
                          throw Object.assign(new Error('injected fault'), {
                            name: 'InjectedFault',
                          });
                        }
                        return result;
                      };
                    }
                    const value = Reflect.get(c, cprop);
                    return typeof value === 'function' ? value.bind(c) : value;
                  },
                });
              };
            }
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }) as mongoose.mongo.Db;
        await expect(
          mongoHashWrites(faultyAfter).hashBuyer(phoneId(1), H(1), [
            hex(1080),
            hex(1081),
          ]),
        ).rejects.toThrow('injected fault');
        // Every write ran before the fault, and none of them survived.
        expect(seen).toBe(failAfter);
        expect(await snapshotOf()).toEqual(before);
      },
    );

    it('given a raw copy that arrives after the targets were read > then the run is not ok and says a plain id remains, and a second run rewrites it', async () => {
      await reset([], RAW_CONVERSIONS());
      const writes = mongoHashWrites(db);
      let late = 0;
      const lateWriter: HashWrites = {
        ...writes,
        hashBuyer: async (plain, hashed, rawCopyIds) => {
          if (plain === phoneId(1) && late === 0) {
            late += 1;
            await conversions().insertOne(
              conversionOf(88, phoneId(1), { raw: { aff_sub1: phoneId(1) } }),
            );
          }
          return writes.hashBuyer(plain, hashed, rawCopyIds);
        },
      };
      const first = await apply({}, { writes: lateWriter });
      expect(late).toBe(1);
      expect(first.complete).toBe(true);
      expect(first.ok).toBe(false);
      expect(first.problems.join(' ')).toMatch(/still hold/);
      expect(first.after?.conversions.raw_aff_sub1_plain_rows).toBe(1);
      // The top-level id of the late conversion was caught by the write itself.
      expect(await conversions().countDocuments({ aff_sub1: phoneId(1) })).toBe(
        0,
      );
      const second = await apply();
      expect(second).toMatchObject({ complete: true, ok: true });
      expect(
        await conversions().countDocuments({
          _id: new ObjectId(hex(1088)),
          'raw.aff_sub1': H(1),
        }),
      ).toBe(1);
    });

    it('given a second apply over the first > then not one stored byte changes, raw included', async () => {
      await reset([], RAW_CONVERSIONS());
      await apply();
      const settled = await snapshotOf();
      const second = await apply();
      expect(await snapshotOf()).toEqual(settled);
      expect(second).toMatchObject({
        rewritten: { rows: 0, conversion_rows: 0, raw_copies: 0 },
        ok: true,
      });
    });
  });

  describe('the quarantine copies', () => {
    it('given parked notices whose payload holds a plain id > then the census counts them and an apply leaves every payload byte for byte as it was, and the run is ok', async () => {
      await reset();
      const payloads: Doc[] = [
        {
          ambiguity_key: 'q1',
          payload: { aff_sub1: phoneId(1), conversion_id: 1 },
        },
        { ambiguity_key: 'q2', payload: { aff_sub1: phoneId(77) } },
        { ambiguity_key: 'q3', payload: { aff_sub1: MEMBER_SUB } },
        { ambiguity_key: 'q4', payload: { aff_sub1: H(1) } },
        { ambiguity_key: 'q5', payload: { conversion_id: 5 } },
        { ambiguity_key: 'q6', payload: 'not an object' },
        // Only an exact plain id counts here, as everywhere in this census.
        { ambiguity_key: 'q7', payload: { aff_sub1: ` ${phoneId(2)}` } },
      ];
      await quarantine().insertMany(payloads.map((doc) => ({ ...doc })));
      const dryReport = await dry();
      expect(
        dryReport.before.quest_conversion_quarantine
          .payload_aff_sub1_plain_rows,
      ).toBe(2);
      expect(dryReport.ok).toBe(true);
      const before = await quarantine()
        .find({})
        .sort({ ambiguity_key: 1 })
        .toArray();
      const report = await apply();
      const after = await quarantine()
        .find({})
        .sort({ ambiguity_key: 1 })
        .toArray();
      expect(after).toEqual(before);
      expect(
        report.after?.quest_conversion_quarantine.payload_aff_sub1_plain_rows,
      ).toBe(2);
      expect(report.ok).toBe(true);
    });
  });

  it('given a row that changes between the read and the write > then the write does not match it, it is counted and left, and the run says so', async () => {
    const reads = mongoHashReads(db);
    let raced = false;
    const racing: HashReads = {
      ...reads,
      plainRowBatch: async (...args) => {
        const page = await reads.plainRowBatch(...args);
        if (!raced && page.length > 0) {
          raced = true;
          // Someone replaced one row's id after it was read.
          await rows().updateOne(
            { _id: new ObjectId(page[0].id) },
            { $set: { buyerId: 'abc.0000000001' } },
          );
        }
        return page;
      },
    };
    const report = await apply({}, { reads: racing });
    expect(report.skipped_changed_rows).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/1 row\(s\) changed/);
    // The row that changed was left exactly as the other writer left it.
    expect(await rows().countDocuments({ buyerId: 'abc.0000000001' })).toBe(1);
  });

  // The late conversion below is dated OLD on purpose: a conversion written or
  // touched inside the quiet window would make the rerun refuse (the changeover
  // guard; the unit spec shows that path and what lowering --quiet-days costs), so
  // this proves the repair a rerun makes once the conversion has been quiet for the
  // window, and not that any rerun is allowed.
  it('given a conversion that arrives with the plain id after its buyer was moved, and has been quiet for the window > then the run says it is not whole, and running it again hashes that conversion and restores the join', async () => {
    const writes = mongoHashWrites(db);
    let late = 0;
    const lateWriter: HashWrites = {
      ...writes,
      hashBuyer: async (plain, hashed, rawCopyIds) => {
        const result = await writes.hashBuyer(plain, hashed, rawCopyIds);
        if (plain === phoneId(2)) {
          late += 1;
          await conversions().insertOne(conversionOf(70, plain));
        }
        return result;
      },
    };
    const first = await apply({}, { writes: lateWriter });
    expect(late).toBe(1);
    expect(first.complete).toBe(true);
    expect(first.ok).toBe(false);
    expect(first.problems.join(' ')).toMatch(/still hold/);

    const second = await apply();
    expect(second).toMatchObject({ complete: true, ok: true });
    // The first run left a plain id beside its buyer's hash; the second merged
    // them, so the join is the clean one again: four ids, three with a row.
    expect(second.join.before.values).toBeGreaterThan(
      second.join.after!.values,
    );
    expect(second.join.after).toEqual({ values: 4, matched: 3 });
    // Buyer 2's late conversion now carries the hash and joins to its row.
    expect(
      await conversions().countDocuments({
        _id: new ObjectId(hex(1070)),
        aff_sub1: H(2),
      }),
    ).toBe(1);
    expect(await rows().countDocuments({ buyerId: H(2) })).toBe(1);
  });

  describe('what stops an apply', () => {
    it('given the unique index is gone > then the preflight says so and an apply refuses, writing nothing', async () => {
      await rows().dropIndex('buyerId_1');
      try {
        const before = await snapshotOf();
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          buyer_id_unique_index: false,
        });
        await expect(apply()).rejects.toThrow(UnsafeStateError);
        expect(await snapshotOf()).toEqual(before);
      } finally {
        await rows().createIndex(
          { buyerId: 1 },
          { unique: true, name: 'buyerId_1' },
        );
      }
    });

    it('given conversions has no index that starts with aff_sub1 > then the preflight says so and an apply refuses, writing nothing: every buyer would scan, and a slow statement is logged with the plain id', async () => {
      await conversions().dropIndex(AFF_SUB1_INDEX);
      try {
        const before = await snapshotOf();
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          conversions_aff_sub1_index: false,
        });
        const report = await dry();
        expect(report.ok).toBe(false);
        expect(report.problems.join(' ')).toMatch(/starts with aff_sub1/);
        await expect(apply()).rejects.toThrow(UnsafeStateError);
        expect(await snapshotOf()).toEqual(before);
      } finally {
        await conversions().createIndex(
          { aff_sub1: 1, conversion_status: 1 },
          { name: AFF_SUB1_INDEX },
        );
      }
    });

    it('given the only index on aff_sub1 is partial > then the preflight does not count it: a query without its filter cannot use it', async () => {
      await conversions().dropIndex(AFF_SUB1_INDEX);
      await conversions().createIndex(
        { aff_sub1: 1 },
        {
          name: 'aff_sub1_partial',
          partialFilterExpression: { conversion_status: 'approved' },
        },
      );
      try {
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          conversions_aff_sub1_index: false,
        });
        await expect(apply()).rejects.toThrow(UnsafeStateError);
      } finally {
        await conversions().dropIndex('aff_sub1_partial');
        await conversions().createIndex(
          { aff_sub1: 1, conversion_status: 1 },
          { name: AFF_SUB1_INDEX },
        );
      }
    });

    // The query planner cannot use a hidden index or one with a collation other
    // than the simple one, so a statement that seeks by it scans the collection.
    // Proved here by the planner itself, not by reading the index listing.
    const winningPlanUsesIndex = async (
      collectionName: string,
      filter: Doc,
    ): Promise<boolean> => {
      const plan = (await db
        .collection(collectionName)
        .find(filter)
        .explain('queryPlanner')) as { queryPlanner: { winningPlan: unknown } };
      return JSON.stringify(plan.queryPlanner.winningPlan).includes('IXSCAN');
    };

    it('given the only aff_sub1 index is hidden > then the planner scans, and the preflight does not count the index, and an apply refuses', async () => {
      await conversions().dropIndex(AFF_SUB1_INDEX);
      await conversions().createIndex(
        { aff_sub1: 1, conversion_status: 1 },
        { name: 'aff_sub1_hidden', hidden: true },
      );
      try {
        expect(
          await winningPlanUsesIndex('conversions', { aff_sub1: phoneId(1) }),
        ).toBe(false);
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          conversions_aff_sub1_index: false,
        });
        const before = await snapshotOf();
        await expect(apply()).rejects.toThrow(UnsafeStateError);
        expect(await snapshotOf()).toEqual(before);
      } finally {
        await conversions().dropIndex('aff_sub1_hidden');
        await conversions().createIndex(
          { aff_sub1: 1, conversion_status: 1 },
          { name: AFF_SUB1_INDEX },
        );
      }
    });

    it('given the only aff_sub1 index has a case-insensitive collation > then the planner scans, and the preflight does not count the index, and an apply refuses', async () => {
      await conversions().dropIndex(AFF_SUB1_INDEX);
      await conversions().createIndex(
        { aff_sub1: 1, conversion_status: 1 },
        {
          name: 'aff_sub1_collated',
          collation: { locale: 'th', strength: 2 },
        },
      );
      try {
        expect(
          await winningPlanUsesIndex('conversions', { aff_sub1: phoneId(1) }),
        ).toBe(false);
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          conversions_aff_sub1_index: false,
        });
        const before = await snapshotOf();
        await expect(apply()).rejects.toThrow(UnsafeStateError);
        expect(await snapshotOf()).toEqual(before);
      } finally {
        await conversions().dropIndex('aff_sub1_collated');
        await conversions().createIndex(
          { aff_sub1: 1, conversion_status: 1 },
          { name: AFF_SUB1_INDEX },
        );
      }
    });

    it('given the unique buyerId index is hidden > then the planner scans, and the preflight does not count the index, and an apply refuses', async () => {
      await rows().dropIndex('buyerId_1');
      await rows().createIndex(
        { buyerId: 1 },
        { name: 'buyerId_hidden', unique: true, hidden: true },
      );
      try {
        expect(
          await winningPlanUsesIndex('usermycashbacks', {
            buyerId: phoneId(1),
          }),
        ).toBe(false);
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          buyer_id_unique_index: false,
        });
        const before = await snapshotOf();
        await expect(apply()).rejects.toThrow(UnsafeStateError);
        expect(await snapshotOf()).toEqual(before);
      } finally {
        await rows().dropIndex('buyerId_hidden');
        await rows().createIndex(
          { buyerId: 1 },
          { unique: true, name: 'buyerId_1' },
        );
      }
    });

    it('given the unique buyerId index has a case-insensitive collation > then the planner scans, and the preflight does not count the index, and an apply refuses', async () => {
      await rows().dropIndex('buyerId_1');
      await rows().createIndex(
        { buyerId: 1 },
        {
          name: 'buyerId_collated',
          unique: true,
          collation: { locale: 'th', strength: 2 },
        },
      );
      try {
        expect(
          await winningPlanUsesIndex('usermycashbacks', {
            buyerId: phoneId(1),
          }),
        ).toBe(false);
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          buyer_id_unique_index: false,
        });
        const before = await snapshotOf();
        await expect(apply()).rejects.toThrow(UnsafeStateError);
        expect(await snapshotOf()).toEqual(before);
      } finally {
        await rows().dropIndex('buyerId_collated');
        await rows().createIndex(
          { buyerId: 1 },
          { unique: true, name: 'buyerId_1' },
        );
      }
    });

    it('given an index with the simple collation named in full > then it is still counted: the control that the planner uses', async () => {
      await conversions().dropIndex(AFF_SUB1_INDEX);
      await conversions().createIndex(
        { aff_sub1: 1, conversion_status: 1 },
        { name: 'aff_sub1_simple', collation: { locale: 'simple' } },
      );
      try {
        expect(
          await winningPlanUsesIndex('conversions', { aff_sub1: phoneId(1) }),
        ).toBe(true);
        expect(await mongoHashReads(db).preflight()).toMatchObject({
          conversions_aff_sub1_index: true,
        });
      } finally {
        await conversions().dropIndex('aff_sub1_simple');
        await conversions().createIndex(
          { aff_sub1: 1, conversion_status: 1 },
          { name: AFF_SUB1_INDEX },
        );
      }
    });

    it('given a plain conversion updated inside the quiet window > then the dry run reports it and an apply refuses', async () => {
      await conversions().updateOne(
        { _id: new ObjectId(hex(1003)) },
        { $set: { updatedAt: new Date('2026-11-10T00:00:00.000Z') } },
      );
      const report = await dry();
      expect(report.before.conversions).toMatchObject({
        plain_rows_recent: 1,
        newest_plain_activity: '2026-11-10',
      });
      expect(report.ok).toBe(false);
      const before = await snapshotOf();
      await expect(apply()).rejects.toThrow(UnsafeStateError);
      expect(await snapshotOf()).toEqual(before);
      // A shorter window that excludes it lets the run through.
      const allowed = await apply({ quietDays: 5 });
      expect(allowed.ok).toBe(true);
    });

    it('given other spellings of a phone id > then the census counts each one, a trailing newline included, and an apply refuses', async () => {
      await reset(
        [
          rowOf(80, ' tmn.0812345080'),
          rowOf(81, 'TMN.0812345081'),
          rowOf(82, 'tmn.0812345082\n'),
          rowOf(83, 'tmn.0812345083 '),
        ],
        [conversionOf(80, '\ttmn.0812345084\n')],
      );
      const report = await dry();
      expect(report.before.usermycashbacks.look_alike).toBe(4);
      expect(report.before.conversions.look_alike_rows).toBe(1);
      // The newline-terminated ones are NOT plain on this server either.
      expect(report.before.usermycashbacks.plain).toBe(28);
      expect(report.ok).toBe(false);
      await expect(apply()).rejects.toThrow(UnsafeStateError);
    });

    it('given a conversion padded with white space only JavaScript knows, and a plain row for the same buyer > then the server counts it as a look-alike and an apply refuses, so the reconciler keeps its join', async () => {
      // The reward reconciler trims with JavaScript, so a conversion whose
      // aff_sub1 is a no-break space and a phone id joins the buyer's plain row
      // there. MongoDB's `\s` alone does not see the padding: the census used to
      // count nothing, the apply was not refused, the row was hashed under a
      // conversion that kept the phone, and the join was lost with the report ok
      // (#2229 privacy High 2, integrity Medium 2).
      await reset(
        [
          rowOf(80, `${NBSP}tmn.0812345080`),
          rowOf(81, `${BOM}tmn.0812345081`),
          rowOf(82, `tmn.0812345082${ch(0x2028)}`),
          rowOf(83, `${ch(0x3000)}tmn.0812345083`),
        ],
        [conversionOf(80, `${NBSP}${phoneId(2)}`)],
      );
      const report = await dry();
      expect(report.before.usermycashbacks.look_alike).toBe(4);
      expect(report.before.conversions.look_alike_rows).toBe(1);
      // Counted as look-alikes, so not as plain or as anything else.
      expect(report.before.usermycashbacks.plain).toBe(28);
      expect(report.before.usermycashbacks.other).toBe(1);
      expect(report.ok).toBe(false);
      const before = await snapshotOf();
      await expect(apply()).rejects.toThrow(UnsafeStateError);
      expect(await snapshotOf()).toEqual(before);
    });

    it('given a look-alike in conversions only, padded with white space only JavaScript knows > then the server counts it and an apply refuses, with no look-alike row at all', async () => {
      await reset([], [conversionOf(81, `${phoneId(1)}${NBSP}`)]);
      const report = await dry();
      expect(report.before.usermycashbacks.look_alike).toBe(0);
      expect(report.before.conversions.look_alike_rows).toBe(1);
      expect(report.ok).toBe(false);
      const before = await snapshotOf();
      await expect(apply()).rejects.toThrow(UnsafeStateError);
      expect(await snapshotOf()).toEqual(before);
    });
  });

  describe('ids that begin like a phone id and are none', () => {
    const ODD_ROWS = [
      'tmn.081-234-5678',
      'tmn.+66812345678',
      `tmn.${THAI_DIGITS}`,
    ];
    const ODD_CONVERSIONS = [
      'tmn.0812345678x',
      'tmn.',
      ` TMN.0812345002x${NBSP}`,
    ];

    it('given such ids in both collections > then the server counts each under tmn_other, the run stays ok, and an apply leaves every one byte for byte as it was', async () => {
      await reset(
        ODD_ROWS.map((id, n) => rowOf(90 + n, id)),
        ODD_CONVERSIONS.map((id, n) => conversionOf(90 + n, id)),
      );
      const report = await dry();
      expect(report.before.usermycashbacks).toMatchObject({
        tmn_other: 3,
        look_alike: 0,
        plain: 28,
        other: 1,
      });
      expect(report.before.conversions).toMatchObject({
        tmn_other_rows: 3,
        look_alike_rows: 0,
        plain_rows: 4,
      });
      expect(report.problems).toEqual([]);
      expect(report.ok).toBe(true);

      const before = await snapshotOf();
      const applied = await apply();
      const after = await snapshotOf();
      const odd = new Set([
        ...ODD_ROWS.map((_, n) => String(new ObjectId(hex(90 + n)))),
        ...ODD_CONVERSIONS.map((_, n) => String(new ObjectId(hex(1090 + n)))),
      ]);
      const only = (docs: Doc[]) =>
        docs.filter((doc) => odd.has(String(doc._id)));
      expect(only(after.rows)).toEqual(only(before.rows));
      expect(only(after.conversions)).toEqual(only(before.conversions));
      expect(only(after.rows)).toHaveLength(3);
      expect(only(after.conversions)).toHaveLength(3);
      expect(applied.after?.usermycashbacks.tmn_other).toBe(3);
      expect(applied.after?.conversions.tmn_other_rows).toBe(3);
      expect(applied.ok).toBe(true);
    });
  });

  it('given every spelling in the helper spec > then the server counts each one under exactly the filters the JavaScript classifier gives it', async () => {
    await rows().deleteMany({});
    await rows().insertMany(
      SAMPLES.map((value, index) => ({
        _id: new ObjectId(hex(500 + index)),
        buyerId: value,
      })),
    );
    const count = (filter: Doc) => rows().countDocuments(filter);
    const plain = SAMPLES.filter((v) => classifyBuyerId(v) === 'plain').length;
    const hashed = SAMPLES.filter(
      (v) => classifyBuyerId(v) === 'hashed',
    ).length;
    const otherPrefix = SAMPLES.filter(
      (v) => classifyBuyerId(v) === 'other_prefix',
    ).length;
    const phoneShaped = SAMPLES.filter((v) =>
      ['plain', 'hashed', 'look_alike'].includes(classifyBuyerId(v)),
    ).length;
    const tmnPrefixed = SAMPLES.filter((v) =>
      ['plain', 'hashed', 'look_alike', 'tmn_other'].includes(
        classifyBuyerId(v),
      ),
    ).length;
    expect(plain).toBeGreaterThan(0);
    expect(tmnPrefixed).toBeGreaterThan(phoneShaped);
    expect(await count({ buyerId: { $regex: PLAIN_BUYER_ID_REGEX } })).toBe(
      plain,
    );
    expect(await count({ buyerId: { $regex: HASHED_BUYER_ID_REGEX } })).toBe(
      hashed,
    );
    expect(
      await count({ buyerId: { $regex: OTHER_PREFIX_BUYER_ID_REGEX } }),
    ).toBe(otherPrefix);
    expect(
      await count({
        buyerId: { $regex: LOOK_ALIKE_BUYER_ID_REGEX, $options: 'i' },
      }),
    ).toBe(phoneShaped);
    expect(
      await count({
        buyerId: { $regex: TMN_PREFIXED_BUYER_ID_REGEX, $options: 'i' },
      }),
    ).toBe(tmnPrefixed);
    // Value by value, so a pair that cancels out cannot hide.
    for (const value of SAMPLES) {
      const [doc] = await rows()
        .find({ buyerId: value })
        .project({ _id: 1 })
        .toArray();
      const only = (regex: Doc) => count({ _id: doc._id, buyerId: regex });
      const kind = classifyBuyerId(value);
      expect({
        value,
        plain: await only({ $regex: PLAIN_BUYER_ID_REGEX }),
        hashed: await only({ $regex: HASHED_BUYER_ID_REGEX }),
        otherPrefix: await only({ $regex: OTHER_PREFIX_BUYER_ID_REGEX }),
        phoneShaped: await only({
          $regex: LOOK_ALIKE_BUYER_ID_REGEX,
          $options: 'i',
        }),
        tmnPrefixed: await only({
          $regex: TMN_PREFIXED_BUYER_ID_REGEX,
          $options: 'i',
        }),
      }).toEqual({
        value,
        plain: kind === 'plain' ? 1 : 0,
        hashed: kind === 'hashed' ? 1 : 0,
        otherPrefix: kind === 'other_prefix' ? 1 : 0,
        phoneShaped: ['plain', 'hashed', 'look_alike'].includes(kind) ? 1 : 0,
        tmnPrefixed: ['plain', 'hashed', 'look_alike', 'tmn_other'].includes(
          kind,
        )
          ? 1
          : 0,
      });
    }
  });

  it('given a complete apply and a dry run > then no id, phone digit or hash appears anywhere in either report', async () => {
    const dryReport = JSON.stringify(await dry());
    const appliedReport = JSON.stringify(await apply());
    for (const text of [dryReport, appliedReport]) {
      expect(text).not.toMatch(/0812345/);
      expect(text).not.toMatch(/\d{16,}/);
      for (const n of PLAIN_IDS) expect(text).not.toContain(H(n));
    }
  });

  // INTEGRITY REVIEW OF #6303, N1. The task-v2 lifecycle stores a hash of each
  // conversion's canonical payload, and for a MyCashBack conversion (no `user_id`)
  // the owner in that hash is `aff_sub1`. A rewrite of `aff_sub1` that leaves the
  // stored hash makes the next unchanged read of the order a new version, or a
  // parked `provider_order_ambiguous` notice, and lets anyone with the database
  // recover the phone from the hash without the key. The member merge recomputes
  // the same hash when it changes the owner; so does this run, but only for a row
  // whose stored hash it can first reproduce from the plain id.
  describe('the lifecycle hash of a task-v2 conversion', () => {
    const PLAIN = 'tmn.0812345678';
    const HASHED = hashBuyerId(KEY, PLAIN);
    const ORDER = 940001;
    let lifecycle: QuestConversionLifecycleService;
    let conversionModel: mongoose.Model<Doc>;
    let transitionModel: mongoose.Model<Doc>;
    let quarantineModel: mongoose.Model<Doc>;

    const order = (affSub1: string): Doc => ({
      conversion_id: ORDER,
      source: 'involve',
      offer_id: 11,
      merchant_id: 22,
      aff_sub1: affSub1,
      conversion_status: 'pending',
      currency: 'THB',
      datetime_conversion: new Date('2026-08-01T03:00:00Z'),
      sale_amount: 1000,
      payout: 50,
      raw: { aff_sub: affSub1, source: 'involve_postback' },
    });
    const stored = (conversionId = ORDER) =>
      conversions().findOne({ conversion_id: conversionId }) as Promise<Doc>;
    const hashOf = (doc: Doc) => doc.lifecycle_payload_hash as string;
    const orderingOf = (doc: Doc) => doc.lifecycle_ordering_key as string;

    beforeAll(async () => {
      conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as unknown as mongoose.Model<Doc>;
      transitionModel = connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      ) as unknown as mongoose.Model<Doc>;
      quarantineModel = connection.model(
        QuestConversionQuarantine.name,
        QuestConversionQuarantineSchema,
      ) as unknown as mongoose.Model<Doc>;
      const outboxModel = connection.model(QuestOutbox.name, QuestOutboxSchema);
      // A transaction cannot create a collection, so they exist first.
      for (const model of [
        transitionModel,
        quarantineModel,
        outboxModel,
      ] as Array<{ createCollection(): Promise<unknown> }>) {
        await model.createCollection();
      }
      // The task-v2 path: the durable journal is required, so the lifecycle
      // writes the versioned transition, and its hash is the one stored.
      lifecycle = new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          conversionModel as never,
          transitionModel as never,
          quarantineModel as never,
          outboxModel as never,
          connection,
        ),
        {
          durableJournalRequired: async () => true,
          assertReady: async () => undefined,
        } as never,
        { freezeMatchingInSession: async () => 0 } as never,
      );
    });

    beforeEach(async () => {
      await transitionModel.deleteMany({});
      await quarantineModel.deleteMany({});
    });

    it('given a tmn. conversion ingested on task-v2 and then hashed > then a re-read that carries the stored hash is a duplicate, authoritative or not, and the stored hash reproduces from the row', async () => {
      expect((await lifecycle.ingest(order(PLAIN), {})).outcome).toBe(
        'applied',
      );
      expect((await lifecycle.ingest(order(PLAIN), {})).outcome).toBe(
        'duplicate',
      );
      const before = await stored();
      expect(before.aff_sub1).toBe(PLAIN);
      expect(conversionLifecyclePayloadHash(before)).toBe(hashOf(before));

      const result = await mongoHashWrites(db).hashBuyer(PLAIN, HASHED, [
        String(before._id),
      ]);

      // The partner's unchanged notice, carrying the id as it is stored now.
      expect((await lifecycle.ingest(order(HASHED), {})).outcome).toBe(
        'duplicate',
      );
      expect(
        (await lifecycle.ingest(order(HASHED), { authoritative: true }))
          .outcome,
      ).toBe('duplicate');
      expect(await transitionModel.countDocuments({})).toBe(1);
      expect(await quarantineModel.countDocuments({})).toBe(0);

      expect(result).toMatchObject({
        conversions: 1,
        lifecycle_hashes: 1,
        lifecycle_hashes_left: 0,
      });

      const after = await stored();
      expect(after.aff_sub1).toBe(HASHED);
      // The hash really changed (it covered the owner), and it still reproduces.
      expect(hashOf(after)).not.toBe(hashOf(before));
      expect(conversionLifecyclePayloadHash(after)).toBe(hashOf(after));
      // The hash half of the ordering key follows it, and the time half stays.
      expect(orderingOf(after)).toBe(
        `${orderingOf(before).slice(0, -hashOf(before).length)}${hashOf(after)}`,
      );
      expect(orderingOf(after).endsWith(`:${hashOf(after)}`)).toBe(true);
      expect(orderingOf(after)).not.toContain(hashOf(before));
    });

    it('given the whole migration over such a conversion > then the report counts it, recomputes it, and the next read is a duplicate', async () => {
      await lifecycle.ingest(order(PLAIN), {});
      // The ingest stamped it with the real clock, which the run's fixed `now`
      // would call recent: age it, as the quiet window needs, leaving the hash.
      await conversions().updateOne(
        { conversion_id: ORDER },
        { $set: { createdAt: OLD, updatedAt: OLD } },
      );
      const before = await stored();
      await rows().insertOne(rowOf(70, PLAIN));
      const dryReport = await dry();
      expect(dryReport.before.conversions).toMatchObject({
        // The fixture's four plain conversions hold a hash that does not
        // reproduce, and this one holds a real one.
        plain_rows_with_lifecycle_hash: 5,
      });
      expect(dryReport.would_rewrite.lifecycle_hash_rows).toBe(5);

      const report = await apply();
      expect(report).toMatchObject({
        ok: true,
        complete: true,
        rewritten: { lifecycle_hashes: 1, lifecycle_hashes_left: 4 },
        after: { conversions: { plain_rows_with_lifecycle_hash: 0 } },
      });
      expect(
        (await lifecycle.ingest(order(HASHED), { authoritative: true }))
          .outcome,
      ).toBe('duplicate');
      const after = await stored();
      expect(conversionLifecyclePayloadHash(after)).toBe(hashOf(after));
      expect(hashOf(after)).not.toBe(hashOf(before));
      // No id, phone digit or hash value in the report.
      const text = JSON.stringify(report);
      expect(text).not.toContain(hashOf(after));
      expect(text).not.toContain(hashOf(before));
      expect(text).not.toContain(HASHED);
    });

    it('given one buyer with a row whose stored hash reproduces, one whose does not, and one that names a member > then only the first is recomputed, and the other two stay byte for byte', async () => {
      const reproduces = {
        ...conversionOf(81, PLAIN, { raw: { aff_sub: PLAIN } }),
        lifecycle_payload_hash: undefined,
      } as Doc;
      reproduces.lifecycle_payload_hash =
        conversionLifecyclePayloadHash(reproduces);
      reproduces.lifecycle_ordering_key = `2025-01-01T00:00:00.000Z:${hashOf(
        reproduces,
      )}`;
      const drifted = conversionOf(82, PLAIN, {
        lifecycle_payload_hash: 'a-hash-that-does-not-reproduce',
        lifecycle_ordering_key:
          '2025-01-01T00:00:00.000Z:a-hash-that-does-not-reproduce',
      });
      const member = {
        ...conversionOf(83, PLAIN, { user_id: new ObjectId(hex(5000)) }),
        lifecycle_payload_hash: undefined,
      } as Doc;
      member.lifecycle_payload_hash = conversionLifecyclePayloadHash(member);
      member.lifecycle_ordering_key = `2025-01-01T00:00:00.000Z:${hashOf(
        member,
      )}`;
      await conversions().insertMany([reproduces, drifted, member]);

      const result = await mongoHashWrites(db).hashBuyer(PLAIN, HASHED, []);
      expect(result).toMatchObject({
        lifecycle_hashes: 1,
        lifecycle_hashes_left: 1,
      });

      const recomputed = await conversions().findOne({ _id: reproduces._id });
      expect(recomputed).toEqual({
        ...reproduces,
        aff_sub1: HASHED,
        raw: { aff_sub: PLAIN },
        lifecycle_payload_hash: conversionLifecyclePayloadHash({
          ...reproduces,
          aff_sub1: HASHED,
        }),
        lifecycle_ordering_key: `2025-01-01T00:00:00.000Z:${conversionLifecyclePayloadHash(
          { ...reproduces, aff_sub1: HASHED },
        )}`,
      });
      expect(hashOf(recomputed!)).not.toBe(hashOf(reproduces));
      // The one that does not reproduce: only aff_sub1 moved.
      expect(await conversions().findOne({ _id: drifted._id })).toEqual({
        ...drifted,
        aff_sub1: HASHED,
      });
      // The one that names a member: its hash covers the member, not aff_sub1,
      // so there is nothing to recompute and nothing is written to it.
      expect(await conversions().findOne({ _id: member._id })).toEqual({
        ...member,
        aff_sub1: HASHED,
      });
    });

    it('given a failure after the hash write > then the stored hash and ordering key roll back with the rest, so the hash was written inside the one transaction', async () => {
      await lifecycle.ingest(order(PLAIN), {});
      const before = await stored();
      await expect(
        mongoHashWrites(faulty(db, 'after')).hashBuyer(PLAIN, HASHED, [
          String(before._id),
        ]),
      ).rejects.toThrow('injected fault');
      expect(await stored()).toEqual(before);
    });
  });
});
