// The D2 law over every committed contract (#3025):
//   equivalentV1(raw, toMongo(model, toPg(model, raw))).equal
// for each contract in packages/db/contracts/code and for a namespace with no
// contract, on two kinds of document: the deterministic edge documents
// (generators.ts edgeDocuments, every edge class in every contract) and a
// bounded number of seeded random documents per contract. The codec keeps the
// stronger property here too: the bytes come back identical.
//
// The coverage manifest is built from what actually ran and must equal the
// committed contract list, so a contract added without being exercised (its
// model throws, or every document is refused) fails the run. An edge class
// counts for a contract only when its documents carry the class's
// distinctive bytes and come back equal.

import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { BSON_TYPE, walkDocument, type BsonElement } from "../../src/bson-walk.ts";
import { equivalentV1 } from "../../src/equivalence.ts";
import {
  EXTRA_BSON,
  modelFor,
  rawOnlyModel,
  type TransformModel,
} from "../../src/transform/model.ts";
import type { PgRows } from "../../src/transform/rows.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import {
  codeContractNames,
  EDGE_CLASSES,
  edgeDocuments,
  generateDocument,
  loadContract,
  type EdgeClass,
} from "./generators.ts";
import { forEachCase, propertyCases, propertySeed } from "./prng.ts";

const RAW_ONLY = "raw-only";
// exclude-ephemeral contracts have no D1 table; modelFor refuses them and
// round-trip property coverage only runs migrate|unknown|migrate-as-fidelity.
const LABELS = [
  ...codeContractNames().filter(
    (name) => loadContract(name).collection_disposition !== "exclude-ephemeral",
  ),
  RAW_ONLY,
];
const SEED = propertySeed();
// Bounded for CI: the default 2 000 cases a spec gives 20 random documents
// a contract, the deep run (D2_PROPERTY_CASES=20000) 200. The edge documents
// run on top, two per class.
const RANDOM_PER_CONTRACT = Math.max(8, Math.ceil(propertyCases() / 100));
const PER_CONTRACT = RANDOM_PER_CONTRACT + EDGE_CLASSES.length * 2;
// Explicit: a case takes about 1 ms; 20 leaves headroom on a loaded machine.
const TIMEOUT = Math.max(10_000, PER_CONTRACT * 20);

interface Coverage {
  readonly edges: Set<EdgeClass>;
  random: number;
  refused: number;
}

/** What ran, per label; read by the manifest test after every contract. */
const coverage = new Map<string, Coverage>();
/** Codec routes the edge documents reached, summed over every contract. */
const routes = {
  envelope: 0,
  ejsonExtras: 0,
  children: 0,
  anomalies: 0,
  nullPresent: 0,
  negZero: 0,
  subtype: 0,
};

function modelOf(label: string): TransformModel {
  return label === RAW_ONLY
    ? rawOnlyModel({ db: "scratch", collection: "tmp" })
    : modelFor(loadContract(label));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Refusals by design (roundtrip.property.spec.ts): an _id the key cannot hold. */
function refusedByDesign(model: TransformModel, error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  if (code === "id-unrepresentable") return true;
  if (model.linkField !== null && code === "link-owner-id") return true;
  const key = model.slots[0]!.shape;
  return key.kind === "id" && key.tag === null && code === "id-ambiguous";
}

/** toPg, toMongo and the law; null when the document is refused by design. */
function roundTrip(label: string, model: TransformModel, raw: Uint8Array): PgRows | null {
  let rows: PgRows;
  try {
    rows = toPg(model, raw);
  } catch (error) {
    if (refusedByDesign(model, error)) return null;
    throw error;
  }
  const back = toMongo(model, rows);
  const result = equivalentV1(raw, back);
  if (!result.equal) {
    const diffs = result.diffs.map((diff) => `${diff.path} ${diff.kind}`);
    throw new Error(`${label}: not v1-equal: ${diffs.join("; ")}`);
  }
  if (!sameBytes(raw, back)) throw new Error(`${label}: bytes differ`);
  return rows;
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });
const TEXT_TYPES: ReadonlySet<number> = new Set([
  BSON_TYPE.string,
  BSON_TYPE.symbol,
  BSON_TYPE.javascript,
]);
const DOT = 0x2e;
const DOLLAR = 0x24;
/** JS Date's range, in ms either side of the epoch. */
const JS_DATE_LIMIT = 8_640_000_000_000_000n;

/** Every element of a document at every depth, with the elements beside it. */
function* elementsOf(
  raw: Uint8Array,
  start = 0,
  depth = 0,
): Generator<{ readonly el: BsonElement; readonly level: readonly BsonElement[] }> {
  const level = walkDocument(raw, start, depth);
  for (const el of level) {
    yield { el, level };
    if (el.type === BSON_TYPE.object || el.type === BSON_TYPE.array) {
      yield* elementsOf(raw, el.valueStart, depth + 1);
    }
  }
}

/**
 * Whether `raw` holds the bytes that make it an `edge` document, so the
 * manifest cannot pass on generators that stopped emitting a class.
 */
function carries(edge: EdgeClass, model: TransformModel, raw: Uint8Array): boolean {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const declared = new Set(model.slots.map((slot) => slot.name));
  const top = walkDocument(raw);
  const name = (el: BsonElement) => raw.subarray(el.nameStart, el.nameEnd);
  const nameText = (el: BsonElement) => new TextDecoder().decode(name(el));
  const bits = (el: BsonElement) => view.getBigUint64(el.valueStart, true);
  const double = (el: BsonElement) => view.getFloat64(el.valueStart, true);
  const sameName = (a: BsonElement, b: BsonElement) =>
    a !== b && a.nameEnd - a.nameStart === b.nameEnd - b.nameStart &&
    name(a).every((byte, i) => raw[b.nameStart + i] === byte);
  const textOf = (el: BsonElement) => raw.subarray(el.valueStart + 4, el.valueEnd - 1);
  const validUtf8 = (bytes: Uint8Array) => {
    try {
      STRICT_UTF8.decode(bytes);
      return true;
    } catch {
      return false;
    }
  };
  const any = (test: (el: BsonElement, level: readonly BsonElement[]) => boolean) => {
    for (const { el, level } of elementsOf(raw)) if (test(el, level)) return true;
    return false;
  };
  const isDouble = (el: BsonElement) => el.type === BSON_TYPE.double;
  switch (edge) {
    case "null":
      return any((el) => el.type === BSON_TYPE.null);
    case "missing":
      return top.length === 1 && nameText(top[0]!) === "_id";
    case "int32":
      return any((el) => el.type === BSON_TYPE.int && view.getInt32(el.valueStart, true) === -(2 ** 31));
    case "double":
      return any((el) => isDouble(el) && double(el) === 2 ** 53);
    case "int64":
      return any((el) => el.type === BSON_TYPE.long && view.getBigInt64(el.valueStart, true) === -(2n ** 63n));
    case "neg-zero":
      return any((el) => isDouble(el) && bits(el) === 0x8000000000000000n);
    case "nan":
      return any((el) => isDouble(el) && bits(el) === 0x7ff0000000000001n);
    case "infinity":
      return any((el) => isDouble(el) && double(el) === Number.NEGATIVE_INFINITY);
    case "duplicate-key":
      return any((el, level) => level.some((other) => sameName(el, other)));
    case "undeclared-key":
      return top.some((el) => !declared.has(nameText(el)));
    case "dollar-key":
      return any((el) => raw[el.nameStart] === DOLLAR);
    case "dotted-key":
      return any((el) => name(el).includes(DOT));
    case "invalid-utf8":
      return any((el) => TEXT_TYPES.has(el.type) && !validUtf8(textOf(el)));
    case "nul":
      return any((el) => TEXT_TYPES.has(el.type) && textOf(el).includes(0x00));
    case "binary-subtype":
      return any((el) => el.type === BSON_TYPE.binData && raw[el.valueStart + 4] === 0x80);
    case "decimal128":
      // The non-canonical coefficient (10^34): its top bits are 0x3041ed09...
      return any((el) => el.type === BSON_TYPE.decimal && view.getUint32(el.valueStart + 12, true) === 0x3041ed09);
    case "date-range":
      return any((el) => el.type === BSON_TYPE.date && view.getBigInt64(el.valueStart, true) > JS_DATE_LIMIT);
    case "money-edge":
      return any((el) => isDouble(el) && double(el) === 0.1 + 0.2);
  }
}

function tallyRoutes(rows: PgRows): void {
  const cells = rows.parent.cells;
  if (cells[EXTRA_BSON] !== undefined) routes.envelope += 1;
  if (typeof cells._extra_ejson === "string") routes.ejsonExtras += 1;
  if (rows.children.length > 0) routes.children += 1;
  if (rows.anomalies.length > 0) routes.anomalies += 1;
  if ((cells._null_present as readonly string[]).length > 0) routes.nullPresent += 1;
  for (const row of [rows.parent, ...rows.children]) {
    const names = Object.keys(row.cells);
    if (names.some((name) => name.endsWith("_neg_zero"))) routes.negZero += 1;
    if (names.some((name) => name.endsWith("__subtype"))) routes.subtype += 1;
  }
}

describe("toPg then toMongo over every committed contract", () => {
  it.each(LABELS)(
    `%s keeps the v1 law and the bytes (edge documents plus ${RANDOM_PER_CONTRACT} random, seed ${SEED})`,
    (label) => {
      const model = modelOf(label);
      const entry: Coverage = { edges: new Set(), random: 0, refused: 0 };
      for (const { edge, variant, raw } of edgeDocuments(model)) {
        const rows = roundTrip(`${label} ${edge}/${variant}`, model, raw);
        // The edge documents carry an _id of the declared type: never refused.
        if (rows === null) throw new Error(`${label} ${edge}/${variant}: refused`);
        tallyRoutes(rows);
        if (carries(edge, model, raw)) entry.edges.add(edge);
      }
      forEachCase(`all-contracts ${label}`, RANDOM_PER_CONTRACT, SEED, (rng) => {
        if (roundTrip(label, model, generateDocument(rng, model)) === null) entry.refused += 1;
        else entry.random += 1;
      });
      coverage.set(label, entry);
    },
    TIMEOUT,
  );

  it("the coverage manifest equals the committed contract list, every edge class in each", () => {
    const committed = readdirSync(new URL("../../../db/contracts/code/", import.meta.url))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .filter(
        (name) => loadContract(name).collection_disposition !== "exclude-ephemeral",
      )
      .sort();
    const exercised = (label: string) => {
      const entry = coverage.get(label);
      return entry !== undefined && entry.edges.size === EDGE_CLASSES.length && entry.random > 0;
    };
    // Named first: the edge classes a contract's documents failed to carry.
    const missing = [...coverage].flatMap(([label, entry]) =>
      EDGE_CLASSES.filter((edge) => !entry.edges.has(edge)).map((edge) => `${label}:${edge}`),
    );
    expect(missing).toEqual([]);
    const manifest = [...coverage.keys()].filter((label) => label !== RAW_ONLY && exercised(label)).sort();
    expect(manifest).toEqual(committed);
    expect(exercised(RAW_ONLY)).toBe(true);
    // The edge documents reach every codec route, not only the easy one.
    for (const [route, count] of Object.entries(routes)) {
      expect(count, route).toBeGreaterThan(0);
    }
  });
});
