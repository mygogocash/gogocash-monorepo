// A synthetic, streaming mongodump archive for the D3 timing harness (#3022,
// plan section 6 step 4).
//
// Nothing here is real data. Every document is built byte by byte from a
// seeded PRNG with the data-model test writers, in users-, usermycashbacks-
// and withdraws-like shapes, so the load and the verify do the same kind of
// work they will do on a real archive. The archive is yielded one frame block
// at a time and never held in memory, so the ~1.5M-document run costs only a
// block of memory.
//
// The framing (prelude, blocks, EOF markers) comes from
// packages/data-model/test/fixtures/archive-writer.ts, the writer the #3046
// reader is tested against.

import { Readable } from "node:stream";
import { createGzip } from "node:zlib";

import {
  blockBytes,
  preludeBytes,
  type ArchiveNamespace,
} from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import {
  arr,
  bool,
  date,
  doc,
  double,
  int32,
  objectId,
  str,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

export const SCALE_DB = "gogocash";
export const DEFAULT_SEED = 0x3022;
/** Documents per archive block; mongodump blocks hold several documents. */
export const DEFAULT_BLOCK_DOCS = 500;

const JAN_1_2026_S = 1_767_225_600;
const DAY_MS = 86_400_000n;

export interface ScaleCounts {
  readonly users: number;
  readonly usermycashbacks: number;
  readonly withdraws: number;
}

export interface ScaleArchiveOptions {
  /** Total documents across the three collections; a whole number >= 3. */
  readonly docs: number;
  readonly seed?: number;
  readonly blockDocs?: number;
  /** Gzip the stream, as mongodump --gzip does. Default false. */
  readonly gzip?: boolean;
}

/**
 * The split of `docs` over the three collections: about 5% users and 2%
 * withdraws, the rest usermycashbacks, as in the production collection
 * sizes, with at least one document each.
 */
export function scaleCounts(docs: number): ScaleCounts {
  if (!Number.isSafeInteger(docs) || docs < 3) {
    throw new RangeError("docs must be a whole number of at least 3");
  }
  const users = Math.max(1, Math.floor(docs / 20));
  const withdraws = Math.max(1, Math.floor(docs / 50));
  return { users, withdraws, usermycashbacks: docs - users - withdraws };
}

/** mulberry32: a small, fast, seeded PRNG. Synthetic data only. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A synthetic ObjectId: seconds after 2026-01-01, a one-byte collection tag,
 * four marker bytes and a 3-byte counter, so ids are unique per tag and n.
 */
function oid(tag: number, n: number): Uint8Array {
  const out = new Uint8Array(12);
  const view = new DataView(out.buffer);
  view.setUint32(0, JAN_1_2026_S + Math.floor(n / 0x1000000), false);
  out[4] = tag;
  out.set([0x5a, 0x5a, 0x5a, 0x5a], 5);
  out[9] = (n >>> 16) & 0xff;
  out[10] = (n >>> 8) & 0xff;
  out[11] = n & 0xff;
  return out;
}

const TAG = { user: 0x01, link: 0x02, umc: 0x03, balance: 0x04, withdraw: 0x05 };
const CURRENCIES = ["THB", "USD", "USDT"] as const;
const MARKETS = ["TH", "VN", "MY"] as const;

const pick = <T>(rand: () => number, items: readonly T[]): T =>
  items[Math.floor(rand() * items.length)]!;

/** A money double with at most two decimals, exact at THB/USD scale. */
const cents = (rand: () => number, max: number) =>
  Math.round(rand() * max * 100) / 100;

function userDoc(rand: () => number, n: number, links: { next: number }): Uint8Array {
  const created = BigInt(JAN_1_2026_S) * 1000n + BigInt(n) * 60_000n;
  const linkCount = Math.floor(rand() * 3);
  const linkIds = Array.from({ length: linkCount }, () => {
    links.next += 1;
    return oid(TAG.link, links.next);
  });
  return doc(
    objectId("_id", oid(TAG.user, n)),
    str("email", `synthetic-${n}@example.invalid`),
    str("market", pick(rand, MARKETS)),
    str("referral_code", `SYN${n.toString(36).toUpperCase()}`),
    // id_firebase_1 is a non-sparse code unique: every user needs its own.
    str("id_firebase", `synthetic-firebase-${n}`),
    int32("session_version", 1 + Math.floor(rand() * 5)),
    bool("disabled", rand() < 0.02 ? 1 : 0),
    date("createdAt", created),
    date("updatedAt", created + DAY_MS),
    arr(
      "mycashback_linked_ids",
      ...linkIds.map((id) => (i: string) => objectId(i, id)),
    ),
    int32("__v", 0),
  );
}

function usermycashbackDoc(
  rand: () => number,
  n: number,
  users: number,
  balances: { next: number },
): Uint8Array {
  const created = BigInt(JAN_1_2026_S) * 1000n + BigInt(n) * 1000n;
  const entries = Math.floor(rand() * 4);
  const balance = Array.from({ length: entries }, () => {
    balances.next += 1;
    const id = oid(TAG.balance, balances.next);
    const whole = rand() < 0.5;
    const amount = whole
      ? int32("amount", Math.floor(rand() * 5000))
      : double("amount", cents(rand, 5000));
    const currency = pick(rand, CURRENCIES);
    return (i: string) => sub(i, objectId("_id", id), amount, str("currency", currency));
  });
  return doc(
    objectId("_id", oid(TAG.umc, n)),
    objectId("user_id", oid(TAG.user, n % users)),
    // buyerId_1 is a non-sparse code unique: every document needs its own.
    str("buyerId", `synthetic-buyer-${n}`),
    arr("balance", ...balance),
    sub(
      "metadata",
      double("firstTimeBonusAmount", cents(rand, 100)),
      bool("gotFirstTimeBonus", rand() < 0.5 ? 1 : 0),
    ),
    bool("banned", 0),
    int32("rating", Math.floor(rand() * 6)),
    date("createdAt", created),
    date("updatedAt", created + DAY_MS),
    int32("__v", 0),
  );
}

function withdrawDoc(rand: () => number, n: number, users: number): Uint8Array {
  const created = BigInt(JAN_1_2026_S) * 1000n + BigInt(n) * 3_600_000n;
  return doc(
    objectId("_id", oid(TAG.withdraw, n)),
    objectId("user_id", oid(TAG.user, n % users)),
    double("amount_total", cents(rand, 20_000)),
    double("amount_net", cents(rand, 20_000)),
    str("currency", "THB"),
    str("market", pick(rand, MARKETS)),
    str("method", rand() < 0.5 ? "bank" : "promptpay"),
    date("createdAt", created),
    int32("__v", 0),
  );
}

const ID_INDEX = '{"options":{},"indexes":[{"v":{"$numberInt":"2"},"key":{"_id":{"$numberInt":"1"}},"name":"_id_"}]}';

export function scaleNamespaces(): readonly ArchiveNamespace[] {
  return ["users", "usermycashbacks", "withdraws"].map((collection) => ({
    db: SCALE_DB,
    collection,
    metadata: ID_INDEX,
  }));
}

/** The raw archive frames, one block at a time. */
async function* frames(options: ScaleArchiveOptions): AsyncGenerator<Uint8Array> {
  const counts = scaleCounts(options.docs);
  const blockDocs = options.blockDocs ?? DEFAULT_BLOCK_DOCS;
  if (!Number.isSafeInteger(blockDocs) || blockDocs < 1) {
    throw new RangeError("blockDocs must be a whole number of at least 1");
  }
  const rand = prng(options.seed ?? DEFAULT_SEED);
  yield preludeBytes({ serverVersion: "8.0.28", namespaces: scaleNamespaces() });

  const links = { next: 0 };
  const balances = { next: 0 };
  const plans: readonly [string, number, (n: number) => Uint8Array][] = [
    ["users", counts.users, (n) => userDoc(rand, n, links)],
    [
      "usermycashbacks",
      counts.usermycashbacks,
      (n) => usermycashbackDoc(rand, n, counts.users, balances),
    ],
    ["withdraws", counts.withdraws, (n) => withdrawDoc(rand, n, counts.users)],
  ];
  for (const [collection, total, make] of plans) {
    for (let start = 0; start < total; start += blockDocs) {
      const docs: Uint8Array[] = [];
      for (let n = start; n < Math.min(total, start + blockDocs); n += 1) {
        docs.push(make(n));
      }
      yield blockBytes({ db: SCALE_DB, collection, docs });
    }
  }
  for (const [collection] of plans) {
    yield blockBytes({ db: SCALE_DB, collection, eof: true });
  }
}

/**
 * A deterministic synthetic archive of `docs` documents as a byte stream:
 * the same options always give the same bytes.
 */
export function scaleArchive(
  options: ScaleArchiveOptions,
): AsyncIterable<Uint8Array> {
  scaleCounts(options.docs);
  if (options.gzip !== true) return frames(options);
  return Readable.from(frames(options)).pipe(createGzip());
}
