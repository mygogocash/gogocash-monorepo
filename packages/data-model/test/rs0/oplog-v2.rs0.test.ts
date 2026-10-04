// rs0 tier (#3017 K13): the $v:2 applier (src/oplog/v2-delta.ts) against
// real oplog entries from a disposable single-node replica set. Run it with
// `npm run test:rs0`; harness.ts picks the target (a local mongod, a loopback
// URI or the compose project) and skips, or under DATA_MODEL_REQUIRE_RS0=1
// fails, when there is none. It needs a mongod only, no mongodump.
//
// A seeded generator issues single-document updates of every kind the
// server logs as a $v:2 delta: $set and $unset at the top level, in nested
// documents and through array indexes, the numeric, $rename, $currentDate
// and $bit operators, $push with $each, $position, $slice and $sort, $pop,
// $pull, $pullAll, $addToSet, all-positional and filtered-positional
// updates, and pipeline updates that set, unset (_id too), reorder and
// rebuild arrays, with a few whole replacements mixed in, some with _id last. Each update's pre-image is the
// post-image read after the one before it (the generator is the only
// writer), its post-image is read back raw, and its oplog entry is read raw
// from local.oplog.rs in log order. Every $v:2 entry must apply to its
// pre-image and equal the server's post-image byte for byte; a replacement's
// o, with its _id moved to the front (idFirst), must equal it too, because
// the compare's window takes that as the document. The data is synthetic and every failure is reported by update
// kind, counts and sizes only.

import { BSON } from "bson";
import {
  Binary,
  BSONRegExp,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoServerError,
  ObjectId,
  Timestamp,
  type Document,
} from "mongodb";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  type TestContext,
} from "vitest";

import { BSON_TYPE, walkDocument } from "../../src/bson-walk.ts";
import {
  applyV2Delta,
  idFirst,
  V2DeltaError,
} from "../../src/oplog/v2-delta.ts";
import { NO_TARGET, REQUIRED, openRs0, type Rs0Target } from "./harness.ts";

/** $v:2 entries the run must apply exactly (the #3017 K13 acceptance floor). */
const MIN_V2_ENTRIES = 500;
/** Modifying updates to issue; some log a replacement instead of a $v:2 delta. */
const TARGET_UPDATES = 720;
/** Attempts before the run gives up reaching TARGET_UPDATES. */
const MAX_ATTEMPTS = 4000;
const DOCS = 24;
const SEED = 0x3017_0d13;
const DB = "rs0_oplog_v2";
const COLLECTION = "docs";

let target: Rs0Target | null = null;

beforeAll(async () => {
  target = await openRs0();
}, 180_000);

afterAll(async () => {
  await target?.close();
}, 60_000);

/** The run's target, or a skip (a failure under DATA_MODEL_REQUIRE_RS0=1). */
function need(ctx: TestContext): Rs0Target {
  if (target === null) {
    if (REQUIRED) throw new Error(`DATA_MODEL_REQUIRE_RS0=1 but ${NO_TARGET}`);
    return ctx.skip(NO_TARGET);
  }
  return target;
}

// ---------------------------------------------------------------------------
// Seeded synthetic values

/** mulberry32: a small deterministic generator, so a failure replays. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)]!;
  return { next, int, pick };
}

type Rng = ReturnType<typeof generator>;

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const word = (rng: Rng): string =>
  Array.from({ length: rng.int(10) }, () => rng.pick([...LETTERS])).join("");
const longWord = (rng: Rng): string => `${word(rng)}-${"w".repeat(24)}`;
const hex24 = (rng: Rng): string =>
  Array.from({ length: 24 }, () => rng.int(16).toString(16)).join("");

/** One value of a random BSON type; documents and arrays nest twice at most. */
function value(rng: Rng, depth = 0): unknown {
  const scalars: (() => unknown)[] = [
    () => new Int32(rng.int(2000) - 1000),
    () => Long.fromNumber(rng.int(1_000_000) * 4099),
    () => new Double(rng.next() * 100),
    () => new Double(-0),
    () => new Double(Number.NaN),
    () => Decimal128.fromString(`${rng.int(1000)}.${rng.int(100)}0`),
    () => word(rng),
    () => rng.int(2) === 1,
    () => null,
    () => new Date(1_700_000_000_000 + rng.int(1_000_000)),
    () =>
      new Binary(Uint8Array.from({ length: rng.int(6) }, () => rng.int(256))),
    () => new ObjectId(hex24(rng)),
    () => new BSONRegExp(word(rng), "i"),
    () => new MinKey(),
    () => new MaxKey(),
    () => new Code(word(rng)),
  ];
  const nested: (() => unknown)[] = [
    () => ({}),
    () => [],
    () => smallDoc(rng, depth + 1),
    () => Array.from({ length: rng.int(4) }, () => value(rng, depth + 1)),
  ];
  return depth < 2 && rng.int(4) === 0
    ? rng.pick(nested)()
    : rng.pick(scalars)();
}

function smallDoc(rng: Rng, depth: number): Document {
  const doc: Document = {};
  for (let k = rng.int(4); k > 0; k -= 1)
    doc[rng.pick(["p", "q", "r", "t"])] = value(rng, depth);
  return doc;
}

const ints = (...values: number[]) => values.map((n) => new Int32(n));

function seedDoc(id: number, rng: Rng): Document {
  return {
    _id: id,
    s: word(rng),
    n: new Int32(rng.int(100)),
    l: Long.fromNumber(rng.int(100_000)),
    d: new Double(1.5),
    dec: Decimal128.fromString("1.10"),
    flag: true,
    when: new Date(1_700_000_000_000),
    nest: {
      x: new Int32(1),
      y: word(rng),
      deep: { z: [new Int32(1), new Int32(2), { w: new Int32(1) }] },
    },
    arr: ints(1, 2, 3),
    items: [
      { k: new Int32(1), v: "a" },
      { k: new Int32(2), v: "b" },
    ],
    matrix: [ints(1, 2), ints(3)],
    tags: ["a", "b"],
    // Long enough that dropping its tail logs an array diff with 'l', not
    // the whole array.
    big: Array.from({ length: 12 }, () => longWord(rng)),
    "\u00e9t\u00e9": word(rng),
    bin: new Binary(Uint8Array.from([1, 2, 3])),
    oid: new ObjectId(hex24(rng)),
  };
}

// ---------------------------------------------------------------------------
// Updates

interface Update {
  readonly label: string;
  readonly update?: Document | Document[];
  readonly options?: Document;
  /** A whole-document replacement instead of an update. */
  readonly replacement?: Document;
}

const lit = (v: unknown) => ({ $literal: v });

function nextUpdate(rng: Rng, id: number): Update {
  const top = [
    "s",
    "n",
    "d",
    "flag",
    "when",
    "nest",
    "arr",
    "items",
    "tags",
    "fresh",
    "\u00e9t\u00e9",
  ];
  const nestedPaths = [
    "nest.x",
    "nest.y",
    "nest.added",
    "nest.deep.z",
    "nest.deep.q",
    "nest.deep.more.k",
    "items.0.v",
    "items.1.k",
    "items.4.v",
    "matrix.0.1",
    "matrix.1.3",
    "arr.1",
    "arr.6",
    "tags.0",
  ];
  const numeric = ["n", "l", "d", "dec", "nest.x", "items.0.k", "counter"];
  const kinds: (() => Update)[] = [
    () => ({
      label: "set-top",
      update: { $set: { [rng.pick(top)]: value(rng) } },
    }),
    () => ({
      label: "set-new",
      update: { $set: { [`f${rng.int(40)}`]: value(rng) } },
    }),
    () => ({
      label: "set-nested",
      update: { $set: { [rng.pick(nestedPaths)]: value(rng) } },
    }),
    () => ({
      label: "set-many",
      update: {
        $set: {
          [rng.pick(nestedPaths)]: value(rng),
          [rng.pick(top)]: value(rng),
        },
      },
    }),
    () => ({
      label: "unset",
      update: {
        $unset: { [rng.pick([...top, ...nestedPaths, "f1", "f2", "f3"])]: "" },
      },
    }),
    () => ({
      label: "unset-many",
      update: { $unset: { [rng.pick(top)]: "", [rng.pick(nestedPaths)]: "" } },
    }),
    () => ({
      label: "inc",
      update: {
        $inc: {
          [rng.pick(numeric)]: rng.pick([
            new Int32(1),
            Long.fromNumber(7),
            new Double(0.5),
          ]),
        },
      },
    }),
    () => ({
      label: "mul",
      update: { $mul: { [rng.pick(numeric)]: new Int32(3) } },
    }),
    () => ({
      label: "min-max",
      update: {
        [rng.pick(["$min", "$max"])]: {
          [rng.pick(numeric)]: new Int32(rng.int(200) - 50),
        },
      },
    }),
    () => ({
      label: "rename",
      update: {
        $rename: Object.fromEntries([
          rng.pick([
            ["s", "s2"],
            ["s2", "s"],
            ["fresh", "fresh2"],
            ["nest.y", "nest.y2"],
            ["nest.y2", "nest.y"],
            ["f1", "f2"],
          ]),
        ]),
      },
    }),
    () => ({
      label: "current-date",
      update: {
        $currentDate: {
          [rng.pick(["when", "stamp"])]: rng.pick([
            true,
            { $type: "timestamp" },
            { $type: "date" },
          ]),
        },
      },
    }),
    () => ({
      label: "bit",
      update: {
        $bit: {
          n: { [rng.pick(["and", "or", "xor"])]: new Int32(rng.int(16)) },
        },
      },
    }),
    () => ({
      label: "push",
      update: {
        $push: { [rng.pick(["arr", "tags", "items", "matrix.0"])]: value(rng) },
      },
    }),
    () => ({
      label: "push-position",
      update: {
        $push: {
          arr: { $each: [value(rng), value(rng)], $position: rng.int(4) },
        },
      },
    }),
    () => ({
      label: "push-slice",
      update: {
        $push: {
          [rng.pick(["arr", "tags"])]: {
            $each: [value(rng)],
            $slice: rng.pick([-3, 2, 4, 0]),
          },
        },
      },
    }),
    () => ({
      label: "push-sort",
      update: {
        $push: { tags: { $each: [word(rng)], $sort: rng.pick([1, -1]) } },
      },
    }),
    () => ({
      label: "pop",
      update: {
        $pop: {
          [rng.pick(["arr", "tags", "items", "matrix"])]: rng.pick([1, -1]),
        },
      },
    }),
    () => ({
      label: "pull",
      update: {
        $pull: {
          [rng.pick(["arr", "tags"])]: rng.pick([
            { $gte: 2 },
            "a",
            new Int32(1),
          ]),
        },
      },
    }),
    () => ({ label: "pull-all", update: { $pullAll: { arr: ints(1, 2) } } }),
    () => ({
      label: "add-to-set",
      update: {
        $addToSet: { tags: { $each: [rng.pick(["a", "z", "q"]), word(rng)] } },
      },
    }),
    () => ({
      label: "positional-all",
      update: { $set: { "items.$[].v": value(rng) } },
    }),
    () => ({
      label: "positional-inc",
      update: { $inc: { "arr.$[]": new Int32(1) } },
    }),
    () => ({
      label: "positional-filtered",
      update: { $set: { "items.$[e].v": value(rng) } },
      options: { arrayFilters: [{ "e.k": { $gte: 2 } }] },
    }),
    () => ({
      label: "pipeline-set",
      update: [
        {
          $set: {
            nest: { $mergeObjects: ["$nest", { added: lit(value(rng)) }] },
            [rng.pick(top)]: lit(value(rng)),
          },
        },
      ],
    }),
    () => ({
      label: "pipeline-unset",
      update: [
        {
          $unset: [rng.pick(top), rng.pick(["nest.x", "nest.deep", "items.v"])],
        },
      ],
    }),
    () => ({
      label: "pipeline-reorder",
      update: [
        {
          $replaceWith: {
            $arrayToObject: { $reverseArray: { $objectToArray: "$$ROOT" } },
          },
        },
      ],
    }),
    () => ({
      label: "pipeline-project",
      update: [
        {
          $replaceWith: {
            _id: "$_id",
            arr: "$arr",
            s: lit(word(rng)),
            nest: "$nest",
            tags: "$tags",
            items: "$items",
          },
        },
      ],
    }),
    () => ({
      label: "pipeline-array",
      update: [
        {
          $set: {
            arr: rng.pick([
              { $reverseArray: "$arr" },
              { $concatArrays: ["$arr", lit([value(rng)])] },
              { $slice: ["$arr", 1, 2] },
              {
                $filter: {
                  input: "$arr",
                  cond: { $ne: ["$$this", new Int32(2)] },
                },
              },
            ]),
          },
        },
      ],
    }),
    () => ({
      label: "pipeline-truncate",
      update: [{ $set: { big: { $slice: ["$big", rng.int(10)] } } }],
    }),
    () => ({
      label: "push-big",
      update: {
        $push: {
          big: {
            $each: Array.from({ length: 1 + rng.int(6) }, () => longWord(rng)),
          },
        },
      },
    }),
    () => ({
      label: "pipeline-map",
      update: [
        {
          $set: {
            items: {
              $map: {
                input: "$items",
                in: { $mergeObjects: ["$$this", { m: lit(value(rng)) }] },
              },
            },
          },
        },
      ],
    }),
    () => ({
      label: "pipeline-unset-id",
      update: [{ $unset: ["_id", rng.pick(top)] }],
    }),
    () => ({ label: "replace", replacement: seedDoc(id, rng) }),
    () => {
      const { _id, ...rest } = seedDoc(id, rng);
      return { label: "replace-id-last", replacement: { ...rest, _id } };
    },
  ];
  return rng.pick(kinds)();
}

// ---------------------------------------------------------------------------
// Raw entries

function field(bytes: Uint8Array, name: string): Uint8Array | null {
  const wanted = Buffer.from(name, "latin1");
  const el = walkDocument(bytes).find(
    (e) =>
      e.nameEnd - e.nameStart === wanted.length &&
      wanted.equals(bytes.subarray(e.nameStart, e.nameEnd)),
  );
  return el === undefined || el.type !== BSON_TYPE.object
    ? null
    : bytes.subarray(el.valueStart, el.valueEnd);
}

const isV2 = (o: Uint8Array): boolean => {
  const first = walkDocument(o)[0];
  return (
    first !== undefined &&
    Buffer.from(o.subarray(first.nameStart, first.nameEnd)).toString(
      "latin1",
    ) === "$v"
  );
};

/** The diff features an o exercises, by section kind (names only). */
function features(diff: Uint8Array, start: number, into: Set<string>): void {
  const elements = walkDocument(diff, start);
  const name = (k: number) =>
    Buffer.from(
      diff.subarray(elements[k]!.nameStart, elements[k]!.nameEnd),
    ).toString("latin1");
  if (elements.length > 0 && name(0) === "a") {
    elements.forEach((el, k) => {
      const tag = name(k)[0];
      if (k === 0) return;
      if (name(k) === "l") into.add("array-l");
      else if (tag === "u") into.add("array-u");
      else if (tag === "s") {
        into.add("array-s");
        features(diff, el.valueStart, into);
      }
    });
    return;
  }
  elements.forEach((el, k) => {
    const section = name(k);
    if (section.startsWith("s")) {
      into.add("s");
      features(diff, el.valueStart, into);
    } else {
      into.add(section);
    }
  });
}

const same = (a: Uint8Array, b: Uint8Array) =>
  Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// ---------------------------------------------------------------------------
// The differential run

interface Applied {
  readonly id: number;
  readonly label: string;
  readonly pre: Uint8Array;
  readonly post: Uint8Array;
}

describe("$v:2 applier against a real replica set (rs0)", () => {
  it(`reproduces mongod's post-image byte for byte for at least ${MIN_V2_ENTRIES} $v:2 entries of generated updates`, async (ctx) => {
    const rs = need(ctx);
    const db = rs.client.db(DB);
    const docs = db.collection(COLLECTION);
    try {
      await db.createCollection(COLLECTION);
      const rng = generator(SEED);
      await docs.insertMany(
        Array.from({ length: DOCS }, (_, k) => seedDoc(k + 1, rng)),
      );
      const current = new Map<number, Uint8Array>();
      for (let id = 1; id <= DOCS; id += 1) {
        current.set(
          id,
          (await docs.findOne({ _id: id } as Document, {
            raw: true,
          })) as unknown as Uint8Array,
        );
      }
      const last = (
        await rs.client
          .db("local")
          .collection("oplog.rs")
          .find({}, { sort: { $natural: -1 }, limit: 1, projection: { ts: 1 } })
          .toArray()
      )[0]!.ts as Timestamp;

      // 1. Updates, each with its pre-image and the server's post-image.
      const applied: Applied[] = [];
      const skipped = { failed: 0, unchanged: 0 };
      for (
        let attempt = 0;
        attempt < MAX_ATTEMPTS && applied.length < TARGET_UPDATES;
        attempt += 1
      ) {
        const id = 1 + rng.int(DOCS);
        const next = nextUpdate(rng, id);
        let modified: number;
        try {
          const result =
            next.replacement === undefined
              ? await docs.updateOne(
                  { _id: id } as Document,
                  next.update!,
                  next.options,
                )
              : await docs.replaceOne(
                  { _id: id } as Document,
                  next.replacement,
                );
          modified = result.modifiedCount;
        } catch (error) {
          // A type conflict the generator walked into: no write, no entry.
          if (!(error instanceof MongoServerError)) throw error;
          skipped.failed += 1;
          continue;
        }
        if (modified === 0) {
          skipped.unchanged += 1;
          continue;
        }
        const post = (await docs.findOne({ _id: id } as Document, {
          raw: true,
        })) as unknown as Uint8Array;
        applied.push({ id, label: next.label, pre: current.get(id)!, post });
        current.set(id, post);
      }

      // 2. Their oplog entries, raw, in log order: one per modifying update.
      const entries = (await rs.client
        .db("local")
        .collection("oplog.rs")
        .find(
          { ns: `${DB}.${COLLECTION}`, op: "u", ts: { $gt: last } },
          { raw: true, sort: { $natural: 1 } },
        )
        .toArray()) as unknown as Uint8Array[];
      expect(
        applied.length,
        `failed ${skipped.failed}, unchanged ${skipped.unchanged}`,
      ).toBe(TARGET_UPDATES);
      expect(entries.length).toBe(applied.length);

      // 3. Every $v:2 entry replayed onto its pre-image.
      const failures: {
        k: number;
        label: string;
        outcome: string;
        pre: number;
        post: number;
      }[] = [];
      const covered = new Set<string>();
      const labels = new Map<string, number>();
      let v2 = 0;
      let replacements = 0;
      entries.forEach((entry, k) => {
        const step = applied[k]!;
        const o = field(entry, "o");
        const o2 = field(entry, "o2");
        if (o === null || o2 === null || BSON.deserialize(o2)._id !== step.id) {
          failures.push({
            k,
            label: step.label,
            outcome: "entry-mismatch",
            pre: step.pre.length,
            post: step.post.length,
          });
          return;
        }
        if (!isV2(o)) {
          replacements += 1;
          const stored = idFirst(o);
          if (stored === null || !same(stored, step.post)) {
            failures.push({
              k,
              label: step.label,
              outcome: "replacement-differs",
              pre: step.pre.length,
              post: step.post.length,
            });
          }
          return;
        }
        v2 += 1;
        labels.set(step.label, (labels.get(step.label) ?? 0) + 1);
        const diff = walkDocument(o)[1];
        if (diff !== undefined && diff.type === BSON_TYPE.object)
          features(o, diff.valueStart, covered);
        try {
          const got = applyV2Delta(step.pre, o);
          if (!same(got, step.post)) {
            failures.push({
              k,
              label: step.label,
              outcome: "bytes-differ",
              pre: step.pre.length,
              post: step.post.length,
            });
          }
        } catch (error) {
          if (!(error instanceof V2DeltaError)) throw error;
          failures.push({
            k,
            label: step.label,
            outcome: error.code,
            pre: step.pre.length,
            post: step.post.length,
          });
        }
      });

      // Value-free: counts and update kinds only.
      console.info(
        `oplog-v2 rs0: ${v2} $v:2 entries applied exactly, ${replacements} replacements, ` +
          `${labels.size} update kinds, ${skipped.failed} refused by the server, ${skipped.unchanged} no-ops, ` +
          `sections ${[...covered].sort().join(" ")}`,
      );
      expect(failures).toEqual([]);
      expect(v2).toBeGreaterThanOrEqual(MIN_V2_ENTRIES);
      expect(v2 + replacements).toBe(applied.length);
      // The run exercised every part of the format, not one easy shape.
      expect([...covered].sort()).toEqual(
        expect.arrayContaining([
          "array-l",
          "array-s",
          "array-u",
          "d",
          "i",
          "s",
          "u",
        ]),
      );
      // Most kinds produced deltas, not a few easy ones.
      expect(labels.size).toBeGreaterThanOrEqual(20);
    } finally {
      await db.dropDatabase();
    }
  }, 170_000);
});
