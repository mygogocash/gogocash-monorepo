// The soak's continuous synthetic writer (#3020 S5): seeded, rate-limited,
// and shaped like the e2e workload's collections (test/e2e/harness.ts
// COLLECTIONS): insertOne, unordered insertMany, updateOne with $set, $unset,
// $inc and $push, replaceOne, deleteOne, small updateMany bursts and 2-5-op
// multi-document transactions, on a collection with images, one without (every
// update rebuilt from its delta), the contracted siwenonces (typed rows) and
// the excluded rate_limit_hits. Ids are unique per run. The live document
// count per collection stays bounded, so the end-of-run oracle stays cheap.
// Nothing here prints a value.

import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";

import { transaction } from "../e2e/harness.ts";
import { mulberry32 } from "./plan.ts";

export interface WorkloadStats {
  readonly operations: number;
  readonly transactions: number;
  readonly errors: number;
}

export interface RunningWorkload {
  /** Stops after the operation in flight; resolves with the counts. */
  stop(): Promise<WorkloadStats>;
}

export interface WorkloadOptions {
  readonly seed: number;
  /** Operations per second (a transaction is one operation). */
  readonly ratePerS: number;
  /** Above this many live documents in a collection, deletes are preferred. */
  readonly maxLive?: number;
}

type Keyed = { _id: string } & Record<string, unknown>;
/** One write, with the live-set change it makes once it has committed. */
type Write = (session?: ClientSession) => Promise<() => void>;

export function startWorkload(db: Db, options: WorkloadOptions): RunningWorkload {
  const random = mulberry32(options.seed ^ 0x5eed);
  const maxLive = options.maxLive ?? 200;
  const docs = db.collection<Keyed>("docs");
  const plain = db.collection<Keyed>("plain");
  const siwes = db.collection("siwenonces");
  const excluded = db.collection<Keyed>("rate_limit_hits");
  const live = { docs: [] as string[], plain: [] as string[], siwe: [] as number[] };
  let next = 0;
  const id = (prefix: string) => `${prefix}-${options.seed}-${(next += 1)}`;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const value = () => `v${Math.floor(random() * 1e9)}`;
  const drop = <T>(items: T[], item: T) => () => {
    const at = items.indexOf(item);
    if (at >= 0) items.splice(at, 1);
  };

  const oid = (n: number) => new ObjectId(n.toString(16).padStart(24, "0"));
  /** A siwenonces document in the contract's column order. */
  const siwe = (n: number, nonce: string): Document => {
    const createdAt = new Date(1_759_000_000_000 + n * 1000);
    return { _id: oid(n), __v: 0, address: `0xsoak${n}`, createdAt, nonce, updatedAt: new Date(createdAt.getTime() + 1) };
  };

  const writes = {
    docInsert: (async (session) => {
      const key = id("d");
      await docs.insertOne({ _id: key, n: 0, s: value(), arr: [1] }, { session });
      return () => void live.docs.push(key);
    }) as Write,
    docUpdate: (async (session) => {
      if (live.docs.length === 0) return writes.docInsert(session);
      const key = pick(live.docs);
      const update = pick<Document>([
        { $set: { s: value(), [`f${Math.floor(random() * 4)}`]: value() } },
        { $unset: { s: "" } },
        { $inc: { n: 1 } },
        { $push: { arr: Math.floor(random() * 100) } },
      ]);
      await docs.updateOne({ _id: key }, update, { session });
      return () => undefined;
    }) as Write,
    docReplace: (async (session) => {
      if (live.docs.length === 0) return writes.docInsert(session);
      const key = pick(live.docs);
      await docs.replaceOne({ _id: key }, { n: 1, replaced: value() }, { session });
      return () => undefined;
    }) as Write,
    docDelete: (async (session) => {
      if (live.docs.length === 0) return writes.docInsert(session);
      const key = pick(live.docs);
      await docs.deleteOne({ _id: key }, { session });
      return drop(live.docs, key);
    }) as Write,
    plainInsert: (async (session) => {
      const key = id("p");
      await plain.insertOne({ _id: key, n: 0, o: { a: 1 }, arr: [1] }, { session });
      return () => void live.plain.push(key);
    }) as Write,
    plainUpdate: (async (session) => {
      if (live.plain.length === 0) return writes.plainInsert(session);
      const key = pick(live.plain);
      const update = pick<Document>([
        { $set: { s: value(), "o.b": value() } },
        { $unset: { "o.a": "" } },
        { $inc: { n: 1 } },
        { $push: { arr: Math.floor(random() * 100) } },
      ]);
      await plain.updateOne({ _id: key }, update, { session });
      return () => undefined;
    }) as Write,
    plainDelete: (async (session) => {
      if (live.plain.length === 0) return writes.plainInsert(session);
      const key = pick(live.plain);
      await plain.deleteOne({ _id: key }, { session });
      return drop(live.plain, key);
    }) as Write,
    siweInsert: (async (session) => {
      const n = (next += 1);
      await siwes.insertOne(siwe(n, value()), { session });
      return () => void live.siwe.push(n);
    }) as Write,
    siweUpdate: (async (session) => {
      if (live.siwe.length === 0) return writes.siweInsert(session);
      const n = pick(live.siwe);
      await siwes.updateOne({ _id: oid(n) }, { $set: { nonce: value() } }, { session });
      return () => undefined;
    }) as Write,
    siweReplace: (async (session) => {
      if (live.siwe.length === 0) return writes.siweInsert(session);
      const n = pick(live.siwe);
      await siwes.replaceOne({ _id: oid(n) }, siwe(n, value()), { session });
      return () => undefined;
    }) as Write,
    siweDelete: (async (session) => {
      if (live.siwe.length === 0) return writes.siweInsert(session);
      const n = pick(live.siwe);
      await siwes.deleteOne({ _id: oid(n) }, { session });
      return drop(live.siwe, n);
    }) as Write,
    excludedInsert: (async (session) => {
      await excluded.insertOne({ _id: id("r"), hits: 1 }, { session });
      return () => undefined;
    }) as Write,
  };

  /** Weighted single writes; a full collection deletes instead of inserting. */
  const single = (): Write => {
    if (live.docs.length > maxLive) return writes.docDelete;
    if (live.plain.length > maxLive) return writes.plainDelete;
    if (live.siwe.length > maxLive) return writes.siweDelete;
    const r = random();
    if (r < 0.16) return writes.docInsert;
    if (r < 0.34) return writes.docUpdate;
    if (r < 0.39) return writes.docReplace;
    if (r < 0.46) return writes.docDelete;
    if (r < 0.54) return writes.plainInsert;
    if (r < 0.7) return writes.plainUpdate;
    if (r < 0.74) return writes.plainDelete;
    if (r < 0.82) return writes.siweInsert;
    if (r < 0.9) return writes.siweUpdate;
    if (r < 0.93) return writes.siweReplace;
    if (r < 0.97) return writes.siweDelete;
    return writes.excludedInsert;
  };

  const stats = { operations: 0, transactions: 0, errors: 0 };
  const operation = async () => {
    const r = random();
    if (r < 0.1) {
      // A 2-5-op transaction; its live-set changes apply once it commits.
      const steps = Array.from({ length: 2 + Math.floor(random() * 4) }, single);
      const after: Array<() => void> = [];
      await transaction(db, async (session) => {
        for (const step of steps) after.push(await step(session));
      });
      for (const change of after) change();
      stats.transactions += 1;
    } else if (r < 0.15) {
      // An unordered batch: one clusterTime, no lsid on 8.x.
      const keys = Array.from({ length: 2 + Math.floor(random() * 4) }, () => id("d"));
      await docs.insertMany(keys.map((key) => ({ _id: key, n: 0, s: value() })), { ordered: false });
      live.docs.push(...keys);
    } else if (r < 0.18 && live.docs.length >= 2) {
      // A small updateMany burst.
      const keys = [...new Set(Array.from({ length: 2 + Math.floor(random() * 3) }, () => pick(live.docs)))];
      await docs.updateMany({ _id: { $in: keys } }, { $inc: { n: 1 } } as Document);
    } else {
      (await single()())();
    }
    stats.operations += 1;
  };

  let stopping = false;
  const interval = 1000 / options.ratePerS;
  const loop = (async () => {
    let due = Date.now();
    while (!stopping) {
      try {
        await operation();
      } catch {
        // Counted, never printed: a driver message can quote a value.
        stats.errors += 1;
      }
      due += interval;
      const wait = due - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      else due = Date.now();
    }
  })();

  return {
    async stop() {
      stopping = true;
      await loop;
      return { ...stats };
    },
  };
}
