import { appendFileSync } from 'node:fs';

import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoCouponInsightsAdapter } from './coupon-insights.mongo.adapter';
import {
  CouponActivity,
  CouponActivitySchema,
} from './schemas/coupon-activity.schema';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import { exactCommandLog } from './testing/exact-command-log';

/**
 * #6463 Part 14: a differential fuzz of the two populate reads of the coupon
 * insights, on a real MongoDB replica set. Skipped unless QA_LOCAL_MONGO_URI is
 * a loopback URI (`npm run test:mongo`).
 *
 * Each dataset is stored once, with raw inserts, so an odd value stays as it was
 * given. Then each read is run twice on the same data, for every coupon of the
 * dataset and for a coupon that is not stored:
 *
 * - OLD: the query `CouponInsightsService` sent before the move, as it was
 *   written and with `populate`, on the real `Coupon` and `Offer` models:
 *   - the insights page: `findById(id).select('name code discount quantity_used
 *     offer_id').populate('offer_id', 'offer_name offer_name_display
 *     countries_iso countries').lean()`;
 *   - the scope check: `findById(id).select('offer_id').populate('offer_id',
 *     'countries_iso countries').lean()`;
 * - NEW: `MongoCouponInsightsAdapter.findCouponForInsights` and
 *   `findCouponOfferScope`;
 *
 * and three things are compared:
 *
 * - answer: the JSON of what the read returned, byte for byte (a key's place, a
 *   cast value and a missing key all count, and an id is its hex string on both
 *   sides);
 * - commands: every driver command on `coupons` and `offers`, whole, as the set
 *   of them (sorted) and as the order they went out in;
 * - error: the name and the message of what a path threw, or neither.
 *
 * Both reads are lean, so the stored value reaches populate as it is. One odd
 * kind is applied per dataset to one stored field of one to three documents: the
 * coupon's `offer_id` (the join), the four fields of the offer a read selects
 * (a number or an array where a name goes), and the four coupon fields it
 * selects. A dataset is made from its target, kind and index only (mulberry32
 * on a hash of the three), so a difference is reproduced from those and nothing
 * else.
 *
 * The result is reported in the PR body: which families agree on every dataset
 * and which differ, with the reason.
 *
 * Environment:
 * - FUZZ_DATASETS: datasets per target and kind (default 2; the report run 40);
 * - FUZZ_OPEN: the same for the open families (default 0: not run);
 * - FUZZ_ONLY: a comma-separated list of `<target>:<kind>:<index>` (one
 *   dataset) or `<target>:<kind>` (every index), to run only those;
 * - FUZZ_OUT: a file to append one JSON line per dataset to.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const DATASETS = positiveInt(process.env.FUZZ_DATASETS, 2);
const ONLY = process.env.FUZZ_ONLY?.split(',');
const OUT = process.env.FUZZ_OUT;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(target: string, kind: string, index: number): number {
  let hash = 2166136261;
  for (const char of `${target}:${kind}:${index}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  return hash;
}

const oid = (n: number) => new Types.ObjectId(n.toString(16).padStart(24, '0'));
const OFFERS = [oid(0xa1), oid(0xa2), oid(0xa3)];
const NOT_STORED = oid(0xee);
const MISSING_COUPON = oid(0xcff);

const ABSENT = Symbol('absent');

/** The odd stored values a target takes, by kind. A function gets the random source. */
type Kind = { name: string; value: (rng: () => number) => unknown };

const GENERIC_KINDS: Kind[] = [
  { name: 'absent', value: () => ABSENT },
  { name: 'null', value: () => null },
  { name: 'empty-text', value: () => '' },
  { name: 'text', value: () => 'odd text' },
  { name: 'numeric-text', value: () => '42' },
  { name: 'number', value: () => 12345 },
  { name: 'boolean', value: () => true },
  { name: 'array-of-text', value: () => ['a', 'b'] },
  { name: 'object', value: () => ({ a: 1 }) },
  { name: 'date', value: () => new Date('2026-11-01T00:00:00.000Z') },
];

const ID_KINDS: Kind[] = [
  { name: 'id-existing', value: (rng) => OFFERS[Math.floor(rng() * 3)] },
  { name: 'id-not-stored', value: () => NOT_STORED },
  { name: 'null', value: () => null },
  { name: 'absent', value: () => ABSENT },
  {
    name: 'hex-lower',
    value: (rng) => OFFERS[Math.floor(rng() * 3)].toHexString(),
  },
  {
    name: 'hex-upper',
    value: (rng) => OFFERS[Math.floor(rng() * 3)].toHexString().toUpperCase(),
  },
  { name: 'hex-not-stored', value: () => NOT_STORED.toHexString() },
  { name: 'text-not-id', value: () => 'not-an-id' },
  { name: 'empty-text', value: () => '' },
  { name: 'number', value: () => 7 },
  { name: 'boolean', value: () => false },
  { name: 'array-one-id', value: () => [OFFERS[0]] },
  { name: 'array-two-ids', value: () => [OFFERS[1], OFFERS[0]] },
  { name: 'array-id-and-not-stored', value: () => [OFFERS[0], NOT_STORED] },
  { name: 'array-empty', value: () => [] },
  { name: 'array-null', value: () => [null] },
  { name: 'array-hex', value: () => [OFFERS[2].toHexString()] },
  { name: 'object-with-id', value: () => ({ _id: OFFERS[1] }) },
  { name: 'object-with-id-not-stored', value: () => ({ _id: NOT_STORED }) },
];

/** Shapes that mix kinds in one value: an id in several forms, a null first. */
const MIXED_KINDS: Kind[] = [
  { name: 'array-with-null-first', value: () => [null, OFFERS[2]] },
  {
    name: 'array-hex-first',
    value: () => [OFFERS[0].toHexString(), OFFERS[0]],
  },
];

/**
 * The open families, off by default (`FUZZ_OPEN=<count>` runs them): stored
 * shapes where the adapter and `populate` still differ, and which nothing
 * writes. Each is named in the PR body with what differs.
 *
 * - `nested-array`, `first-element-array`, `first-element-object`: a stored
 *   array whose first element is itself an array or an object holding an `_id`.
 *   Populate joins an array of documents or that document; the adapter joins
 *   one document or null (named in `offer-populate-join.ts`).
 * - `object-*`: an object with no `_id` where an id goes. The lookup fails on a
 *   `{ a: 1 }` with another message than populate's, and populate lets `{}` and
 *   `{ id: <hex> }` through where the adapter fails.
 */
const OPEN_KINDS: Kind[] = [
  { name: 'nested-array', value: () => [[OFFERS[0]], OFFERS[1]] },
  {
    name: 'first-element-array',
    value: () => [[OFFERS[0], OFFERS[1]], OFFERS[2]],
  },
  {
    name: 'first-element-object',
    value: () => [{ _id: OFFERS[1] }, OFFERS[0]],
  },
  { name: 'object-empty', value: () => ({}) },
  { name: 'object-other-key', value: () => ({ a: 1 }) },
  {
    name: 'object-with-hex-key',
    value: () => ({ id: OFFERS[0].toHexString() }),
  },
  {
    name: 'object-with-array-id',
    value: () => ({ _id: [OFFERS[0], OFFERS[1]] }),
  },
];
const OPEN_DATASETS = positiveInt(process.env.FUZZ_OPEN, 0);

const OFFER_FIELDS = [
  'offer_name',
  'offer_name_display',
  'countries_iso',
  'countries',
] as const;
const COUPON_FIELDS = ['name', 'code', 'discount', 'quantity_used'] as const;

type Target = {
  name: string;
  kinds: Kind[];
  apply: (world: World, rng: () => number, value: unknown) => void;
};

type World = { offers: Row[]; coupons: Row[] };

function baseWorld(): World {
  const offers: Row[] = OFFERS.map((_id, i) => ({
    _id,
    offer_name: `Shop ${i + 1}`,
    offer_name_display: ` Shop ${i + 1} shown `,
    countries_iso: ['TH'],
    countries: 'Thailand',
    tracking_link: `https://track.example/${i + 1}`,
    brand_id: oid(0xb1 + i),
    commissions: [{ rate: '9%' }],
  }));
  const coupons: Row[] = [0, 1, 2, 3].map((i) => ({
    _id: oid(0xc00 + i),
    name: `Coupon ${i + 1}`,
    code: `CODE${i + 1}`,
    discount: 10 + i,
    quantity_used: i,
    offer_id: OFFERS[i % 3],
    quantity: 50,
    disabled: false,
    description: 'never read here',
    createdAt: new Date(Date.UTC(2026, 9, 1) + i * 60_000),
    updatedAt: new Date(Date.UTC(2026, 9, 1) + i * 60_000),
  }));
  return { offers, coupons };
}

/** Sets a field on one to three of the rows; an `ABSENT` value deletes the key. */
function oddOn(rows: Row[], rng: () => number, field: string, value: unknown) {
  const count = 1 + Math.floor(rng() * 3);
  const picked = new Set<number>();
  while (picked.size < Math.min(count, rows.length)) {
    picked.add(Math.floor(rng() * rows.length));
  }
  for (const index of picked) {
    if (value === ABSENT) delete rows[index][field];
    else rows[index][field] = value;
  }
}

function targets(): Target[] {
  const joinKinds = [
    ...ID_KINDS,
    ...MIXED_KINDS,
    ...(OPEN_DATASETS > 0 ? OPEN_KINDS : []),
  ];
  return [
    {
      name: 'coupon.offer_id',
      kinds: joinKinds,
      apply: (world, rng, value) =>
        oddOn(world.coupons, rng, 'offer_id', value),
    },
    ...OFFER_FIELDS.map((field) => ({
      name: `offer.${field}`,
      kinds: GENERIC_KINDS,
      apply: (world: World, rng: () => number, value: unknown) =>
        oddOn(world.offers, rng, field, value),
    })),
    ...COUPON_FIELDS.map((field) => ({
      name: `coupon.${field}`,
      kinds: GENERIC_KINDS,
      apply: (world: World, rng: () => number, value: unknown) =>
        oddOn(world.coupons, rng, field, value),
    })),
  ];
}

describeLocalMongo(
  'the coupon insights reads, populate against plain lookups, on a real MongoDB (#6463 Part 14)',
  () => {
    jest.setTimeout(900_000);
    const database = `data_access_coupon_insights_fuzz_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let coupons: Model<Coupon>;
    let activities: Model<CouponActivity>;
    let offers: Model<Offer>;
    const commands = () =>
      exactCommandLog(() => connection, ['coupons', 'offers']);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      coupons = connection.model(Coupon.name, CouponSchema);
      activities = connection.model(CouponActivity.name, CouponActivitySchema);
      offers = connection.model(Offer.name, OfferSchema);
      await coupons.createCollection();
      await offers.createCollection();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () =>
      new MongoCouponInsightsAdapter(coupons, activities, offers);

    /** What one path did: the JSON it answered, or what it threw, and its commands. */
    type Run = {
      answer: string | null;
      error: string | null;
      commands: string[];
    };

    async function run(path: () => Promise<unknown>): Promise<Run> {
      const log = commands();
      await log.begin();
      let answer: string | null = null;
      let error: string | null = null;
      try {
        answer = JSON.stringify(await path());
      } catch (caught) {
        const failure = caught as Error;
        error = `${failure.name}: ${failure.message}`;
      }
      // Every read here is awaited before the next starts, so no command of a
      // path that rejected is still on its way.
      return { answer, error, commands: (await log.end()) as string[] };
    }

    const head = (run: Run) => ({
      error: run.error,
      answer: run.answer === null ? null : run.answer.slice(0, 700),
      commands: run.commands.map((command) => command.slice(0, 260)),
    });

    function differences(read: string, oldRun: Run, newRun: Run): string[] {
      const out: string[] = [];
      if (oldRun.answer !== newRun.answer) out.push(`${read}: answer`);
      if (oldRun.error !== newRun.error) out.push(`${read}: error`);
      if (
        JSON.stringify([...oldRun.commands].sort()) !==
        JSON.stringify([...newRun.commands].sort())
      ) {
        out.push(`${read}: commands`);
      } else if (
        JSON.stringify(oldRun.commands) !== JSON.stringify(newRun.commands)
      ) {
        out.push(`${read}: command order`);
      }
      return out;
    }

    // ---- the old queries, as CouponInsightsService sent them before the move ----

    const oldInsights = (id: Types.ObjectId) =>
      coupons
        .findById(id)
        .select('name code discount quantity_used offer_id')
        .populate(
          'offer_id',
          'offer_name offer_name_display countries_iso countries',
        )
        .lean();

    const oldScope = (id: Types.ObjectId) =>
      coupons
        .findById(id)
        .select('offer_id')
        .populate('offer_id', 'countries_iso countries')
        .lean();

    async function dataset(target: Target, kind: Kind, index: number) {
      const rng = mulberry32(seedOf(target.name, kind.name, index));
      const world = baseWorld();
      target.apply(world, rng, kind.value(rng));
      await Promise.all([coupons.deleteMany({}), offers.deleteMany({})]);
      await offers.collection.insertMany(world.offers);
      await coupons.collection.insertMany(world.coupons);

      const found: string[] = [];
      const detail: unknown[] = [];
      const compare = async (
        read: string,
        oldPath: () => Promise<unknown>,
        newPath: () => Promise<unknown>,
      ) => {
        const oldRun = await run(oldPath);
        const newRun = await run(newPath);
        const flags = differences(read, oldRun, newRun);
        found.push(...flags);
        if (flags.length > 0) {
          detail.push({ read, old: head(oldRun), new: head(newRun) });
        }
      };

      const ids = world.coupons.map((row) => row._id as Types.ObjectId);
      for (const id of [...ids, MISSING_COUPON]) {
        const hex = id.toHexString();
        await compare(
          `insights ${hex}`,
          () => oldInsights(id),
          () => adapter().findCouponForInsights(hex),
        );
        await compare(
          `scope ${hex}`,
          () => oldScope(id),
          () => adapter().findCouponOfferScope(hex),
        );
      }
      return { found, detail };
    }

    const wanted = (target: Target, kind: Kind, index: number) =>
      ONLY === undefined ||
      ONLY.includes(`${target.name}:${kind.name}:${index}`) ||
      ONLY.includes(`${target.name}:${kind.name}`);

    for (const target of targets()) {
      for (const kind of target.kinds) {
        const count = OPEN_KINDS.includes(kind) ? OPEN_DATASETS : DATASETS;
        it(`${target.name} stored as ${kind.name}: old and new agree on both reads (${count} datasets)`, async () => {
          const failures: string[] = [];
          for (let index = 0; index < count; index++) {
            if (!wanted(target, kind, index)) continue;
            const { found, detail } = await dataset(target, kind, index);
            if (OUT) {
              appendFileSync(
                OUT,
                `${JSON.stringify({ target: target.name, kind: kind.name, index, differences: found, detail })}\n`,
              );
            }
            for (const line of found) {
              failures.push(`${target.name}:${kind.name}:${index} ${line}`);
            }
          }
          expect(failures).toEqual([]);
        });
      }
    }
  },
);
