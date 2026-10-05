// Raw-document and PG-native row generators for the D2 property specs.
//
// Documents are written byte by byte (test/fixtures/raw-bson-writer.ts), so
// they can hold what a JS object cannot: Int32 against Double, duplicate and
// out-of-order names, NUL and invalid UTF-8, unsorted regex flags and
// non-canonical Decimal128. Every generated value is synthetic and
// low-entropy. Money doubles come from packages/money's seeded sampler.

import { readdirSync, readFileSync } from "node:fs";

import { Decimal128 } from "bson";

import type {
  BsonTypeName,
  Contract,
  ContractIndex,
  ContractPath,
} from "../../../db/src/contract.ts";
import { createDoubleSampler } from "../../../money/test/support/prng.ts";
import { toShortestDecimal } from "../../../money/src/index.ts";
import { BSON_TYPE } from "../../src/bson-walk.ts";
import { walkDocument } from "../../src/bson-walk.ts";
import { arrayBytes, documentBytes, wrapperValue } from "../../src/transform/bson-bytes.ts";
import {
  derivedJsonb,
  encodeValueFidelity,
} from "../../src/transform/fidelity.ts";
import { newObjectId } from "../../src/transform/ids.ts";
import {
  TTL_COLUMN,
  negZeroCell,
  type SlotModel,
  type TransformModel,
} from "../../src/transform/model.ts";
import type { PgCell, PgRow, PgRows } from "../../src/transform/rows.ts";
import { dateCell, truncateToMillis } from "../../src/transform/time.ts";
import {
  arr,
  binary,
  bool,
  code,
  codeWithScope,
  date,
  dbPointer,
  decimal128,
  doc,
  double,
  doubleBits,
  element,
  int32,
  int64,
  maxKey,
  minKey,
  nul,
  objectId,
  regex,
  str,
  sub,
  symbol,
  timestamp,
  undef,
} from "../fixtures/raw-bson-writer.ts";
import type { Rng } from "./prng.ts";

// ------------------------------------------------------------- contracts

const CONTRACTS = new URL("../../../db/contracts/code/", import.meta.url);

/** A code contract from packages/db/contracts/code. */
export function loadContract(collection: string): Contract {
  return JSON.parse(
    readFileSync(new URL(`${collection}.json`, CONTRACTS), "utf8"),
  ) as Contract;
}

/** Every committed code contract's file name without `.json`, sorted. */
export function codeContractNames(): string[] {
  return readdirSync(CONTRACTS)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort();
}

function path(
  segments: string[],
  types: BsonTypeName[],
  extra: Partial<ContractPath> = {},
): ContractPath {
  return {
    segments,
    declared_types: types,
    observed_types: null,
    presence: null,
    disposition: "migrate",
    null_meaning_post_flip: "undecided",
    fidelity: "none",
    type_tag: false,
    money: null,
    constraints: [],
    source: "code",
    ...extra,
  };
}

function index(
  name: string,
  field: string,
  extra: Partial<ContractIndex> = {},
): ContractIndex {
  return {
    name,
    key: [[field, 1]],
    unique: false,
    sparse: false,
    source: "code",
    autoIndex_effective: true,
    ...extra,
  };
}

/**
 * A synthetic contract with one path per column class the emitter knows:
 * every scalar BSON type, tagged numeric and text, money text (plain and
 * on-chain tagged), Mixed, a subdocument with a money copy, a plain array, a
 * money subdocument array and a money scalar array (child tables), and a TTL.
 */
export function allTypesContract(
  indexes: ContractIndex[] = [
    index("expires_1", "expires", { expireAfterSeconds: 60 }),
  ],
): Contract {
  const perCurrency = (currency: string) => ({
    scale: 6,
    scale_kind: "per-currency" as const,
    currency_field: currency,
  });
  return {
    contract_version: 1,
    transform_version: 0,
    relation: "v1",
    namespace: { db: null, collection: "d2_all_types" },
    source: "code",
    code_refs: [],
    options: {
      timestamps: false,
      autoIndex: true,
      versionKey: false,
      strict: true,
      collection_resolution: "explicit",
    },
    paths: [
      path(["_id"], ["objectId"]),
      path(["f_double"], ["double"]),
      path(["f_string"], ["string"]),
      path(["f_oid"], ["objectId"]),
      path(["f_bool"], ["bool"]),
      path(["f_date"], ["date"]),
      path(["f_int"], ["int"]),
      path(["f_long"], ["long"]),
      path(["f_decimal"], ["decimal"]),
      path(["f_bin"], ["binData"]),
      path(["f_ts"], ["timestamp"]),
      path(["f_regex"], ["regex"]),
      path(["f_symbol"], ["symbol"]),
      path(["f_code"], ["javascript"]),
      path(["f_num"], ["double", "int"], { type_tag: true }),
      path(["f_tag"], ["string", "objectId"]),
      path(["currency"], ["string"]),
      path(["f_money"], ["double", "int"], {
        type_tag: true,
        money: perCurrency("currency"),
      }),
      path(["f_money_text"], ["string"], {
        money: { scale: 0, scale_kind: "fixed" },
      }),
      path(["f_atomic"], ["string", "int"], {
        money: { scale: 0, scale_kind: "on-chain" },
      }),
      path(["f_mixed"], ["mixed"], { fidelity: "ejson" }),
      path(["f_obj"], ["object"]),
      path(["f_obj", "inner"], ["string"]),
      path(["f_obj", "amt"], ["double"], {
        money: { scale: 2, scale_kind: "fixed" },
      }),
      path(["f_arr"], ["array"]),
      path(["f_arr", "*"], ["string"]),
      path(["lines"], ["array"]),
      path(["lines", "*", "_id"], ["objectId"]),
      path(["lines", "*", "amount"], ["double", "int"], {
        type_tag: true,
        money: perCurrency("lines.*.currency"),
      }),
      path(["lines", "*", "currency"], ["string"]),
      path(["lines", "*", "note"], ["string"]),
      path(["lines", "*", "when"], ["date"]),
      path(["vals"], ["array"]),
      path(["vals", "*"], ["double"], {
        money: { scale: 2, scale_kind: "fixed" },
      }),
      path(["expires"], ["date"]),
    ],
    indexes,
    collection_disposition: "migrate",
  };
}

// ------------------------------------------------------------ raw values

const ENCODER = new TextEncoder();
const utf8 = (text: string) => ENCODER.encode(text);

type Name = string | Uint8Array;

/**
 * Set for the length of one generated document. A clean document holds only
 * what typed columns and _extra_ejson carry, in layout order, so the wide real
 * contracts reach the no-envelope route too; the rest exercise everything.
 */
let clean = false;
/** An element builder: the same value under any name (array items need '0'..). */
type Item = (name: Name) => Uint8Array;

/** Text values: ASCII, Thai, emoji, money-like and hex-like, plus bytes no text cell may hold. */
function stringBytes(rng: Rng): Uint8Array {
  switch (rng.int(clean ? 8 : 0, 11)) {
    case 0:
      return new Uint8Array(0);
    case 1:
      return utf8("สวัสดี");
    case 2:
      return utf8("💸 cashback");
    case 3:
      return utf8("12.50");
    case 4:
      return utf8("aaaabbbbccccddddeeeeffff");
    case 5:
      // Invalid UTF-8: a lead byte with no continuation.
      return Uint8Array.from([0x61, 0xc3, 0x28]);
    case 6:
      // An interior NUL, legal in a BSON string and not in PG text.
      return Uint8Array.from([0x61, 0x00, 0x62]);
    case 7:
      // A byte order mark, which a decoder may silently drop.
      return Uint8Array.from([0xef, 0xbb, 0xbf, 0x61]);
    default:
      return utf8(`word${rng.int(0, 999)}`);
  }
}

const CURRENCIES = ["THB", "USD", "USDT", "USDC", "cUSD", "XYZ"] as const;

const DECIMALS = ["0", "1.50", "-12.345", "100", "1E+3", "-0", "NaN", "0.000001"];

function decimalBytes(rng: Rng): Uint8Array {
  if (!clean && rng.chance(0.2)) return rng.bytes(16);
  const text = clean ? rng.pick(["0", "1.50", "-12.345"]) : rng.pick(DECIMALS);
  return Uint8Array.from(Decimal128.fromString(text).bytes);
}

/** Millisecond dates: ordinary, JS-range and PG-range edges, and beyond. */
function millis(rng: Rng): bigint {
  switch (rng.int(clean ? 5 : 0, 9)) {
    case 0:
      return -210_866_803_200_000n;
    case 1:
      return 9_224_318_016_000_000n - 1n;
    case 2:
      return 9_224_318_016_000_000n;
    case 3:
      return 8_640_000_000_000_001n;
    case 4:
      return -(2n ** 63n);
    default:
      return BigInt(rng.int(-2_000_000_000, 2_000_000_000)) * 1000n +
        BigInt(rng.int(0, 999));
  }
}

const REGEX_FLAGS = ["", "i", "ims", "si", "x", "mi", "u"];

/** The names an undeclared field may carry, regular and irregular. */
const EXTRA_NAMES: readonly Name[] = [
  "note",
  "extra_field",
  "legacyFlag",
  "z",
  "$x",
  "a.b",
  "12",
  "0",
  "$numberInt",
  "$oid",
  "$date",
  "__proto__",
  "",
  utf8("ชื่อ"),
  Uint8Array.from([0xff, 0x61]),
  Uint8Array.from([0xc3, 0x28]),
];

function int32Value(rng: Rng): number {
  return rng.pick([0, 5, -1, 2 ** 31 - 1, -(2 ** 31), rng.int(-1000, 1000)]);
}

function int64Value(rng: Rng): bigint {
  return rng.pick([
    0n,
    2n ** 53n + 1n,
    -(2n ** 63n),
    2n ** 63n - 1n,
    BigInt(rng.int(-1000, 1000)),
  ]);
}

/** Any BSON value at all, nested to `depth`. */
function anyValue(rng: Rng, sample: () => number, depth: number): Item {
  const pick = rng.int(0, depth > 0 ? 22 : 20);
  switch (pick) {
    case 0: {
      const value = sample();
      return (name) => double(name, value);
    }
    case 1: {
      const bits = 0x7ff0000000000000n | BigInt(rng.int(1, 0xfffff));
      return (name) => doubleBits(name, bits);
    }
    case 2: {
      const bytes = stringBytes(rng);
      return (name) => str(name, bytes);
    }
    case 3: {
      const subtype = rng.pick([0, 2, 3, 4, 5, 0x80]);
      const bytes = rng.bytes(rng.pick([0, 4, 16]));
      return (name) => binary(name, subtype, bytes);
    }
    case 4:
      return (name) => undef(name);
    case 5: {
      const bytes = rng.bytes(12);
      return (name) => objectId(name, bytes);
    }
    case 6: {
      const byte = rng.int(0, 1);
      return (name) => bool(name, byte);
    }
    case 7: {
      const ms = millis(rng);
      return (name) => date(name, ms);
    }
    case 8:
      return (name) => nul(name);
    case 9: {
      const flags = rng.pick(REGEX_FLAGS);
      return (name) => regex(name, "a+b", flags);
    }
    case 10: {
      const id = rng.bytes(12);
      return (name) => dbPointer(name, "db.coll", id);
    }
    case 11:
      return (name) => code(name, "function () {}");
    case 12:
      return (name) => symbol(name, "sym");
    case 13: {
      const scope = doc(int32("x", 1));
      return (name) => codeWithScope(name, "x", scope);
    }
    case 14: {
      const value = int32Value(rng);
      return (name) => int32(name, value);
    }
    case 15: {
      const value = int64Value(rng);
      return (name) => timestamp(name, value);
    }
    case 16: {
      const value = int64Value(rng);
      return (name) => int64(name, value);
    }
    case 17: {
      const bytes = decimalBytes(rng);
      return (name) => decimal128(name, bytes);
    }
    case 18:
      return (name) => minKey(name);
    case 19:
      return (name) => maxKey(name);
    case 20: {
      const value = sample();
      return (name) => double(name, value);
    }
    case 21: {
      const fields = Array.from({ length: rng.int(0, 3) }, () => {
        const field = rng.chance(0.3) ? rng.pick(EXTRA_NAMES) : `k${rng.int(0, 3)}`;
        return anyValue(rng, sample, depth - 1)(field);
      });
      return (name) => sub(name, ...fields);
    }
    default: {
      const items = Array.from({ length: rng.int(0, 3) }, () =>
        anyValue(rng, sample, depth - 1),
      );
      if (rng.chance(0.15) && items.length > 1) {
        // Out-of-order array keys: '1' before '0'.
        const body = doc(...items.map((item, i) => item(String(items.length - 1 - i))));
        return (name) => element(BSON_TYPE.array, name, body);
      }
      return (name) => arr(name, ...items);
    }
  }
}

// ------------------------------------------------------------ slot values

function scalarItem(rng: Rng, slot: SlotModel, sample: () => number, currencies: ReadonlySet<string>): Item {
  const shape = slot.shape;
  if (shape.kind !== "scalar") throw new Error("not a scalar slot");
  if (currencies.has(slot.name) && shape.sql === "text") {
    const currency = rng.pick(CURRENCIES);
    return (name) => str(name, currency);
  }
  switch (shape.type) {
    case BSON_TYPE.objectId: {
      const bytes = rng.bytes(12);
      return (name) => objectId(name, bytes);
    }
    case BSON_TYPE.string: {
      const bytes = stringBytes(rng);
      return (name) => str(name, bytes);
    }
    case BSON_TYPE.symbol: {
      const bytes = stringBytes(rng);
      return (name) => symbol(name, bytes);
    }
    case BSON_TYPE.javascript: {
      const bytes = stringBytes(rng);
      return (name) => code(name, bytes);
    }
    case BSON_TYPE.regex: {
      const flags = clean ? "i" : rng.pick(REGEX_FLAGS);
      const pattern = rng.pick(["a+b", "a/b", "^x$"]);
      return (name) => regex(name, pattern, flags);
    }
    case BSON_TYPE.int: {
      const value = int32Value(rng);
      return (name) => int32(name, value);
    }
    case BSON_TYPE.long: {
      const value = int64Value(rng);
      return (name) => int64(name, value);
    }
    case BSON_TYPE.timestamp: {
      const value = int64Value(rng);
      return (name) => timestamp(name, value);
    }
    case BSON_TYPE.double: {
      if (!clean && rng.chance(0.05)) {
        const bits = 0xfff0000000000000n | BigInt(rng.int(1, 0xfffff));
        return (name) => doubleBits(name, bits);
      }
      const value = sample();
      return (name) => double(name, value);
    }
    case BSON_TYPE.decimal: {
      const bytes = decimalBytes(rng);
      return (name) => decimal128(name, bytes);
    }
    case BSON_TYPE.bool: {
      const byte = rng.int(0, 1);
      return (name) => bool(name, byte);
    }
    case BSON_TYPE.date: {
      const ms = millis(rng);
      return (name) => date(name, ms);
    }
    case BSON_TYPE.binData: {
      const subtype = clean ? 0 : rng.pick([0, 0, 4, 5, 2]);
      const bytes = rng.bytes(rng.pick([0, 3, 16]));
      return (name) => binary(name, subtype, bytes);
    }
    default:
      throw new Error("scalar type not generated");
  }
}

function numericItem(rng: Rng, sample: () => number): Item {
  switch (rng.int(0, 4)) {
    case 0: {
      const value = int32Value(rng);
      return (name) => int32(name, value);
    }
    case 1: {
      const value = int64Value(rng);
      return (name) => int64(name, value);
    }
    case 2: {
      const bytes = decimalBytes(rng);
      return (name) => decimal128(name, bytes);
    }
    default: {
      const value = sample();
      return (name) => double(name, value);
    }
  }
}

const MONEY_TEXTS = ["123.45", "-0.5", "1000", "0", "01.50", "1e3", "abc", "", "-0", "1.5"];

function linkedIdsItem(rng: Rng): Item {
  const id = rng.bytes(12);
  let hex = "";
  for (const byte of id) hex += byte.toString(16).padStart(2, "0");
  const items: Item[] = Array.from({ length: rng.int(0, 4) }, () => {
    switch (rng.int(0, 4)) {
      case 0:
        return (name) => objectId(name, id);
      case 1:
        return (name) => str(name, hex);
      case 2:
        return (name) => str(name, hex.toUpperCase());
      case 3:
        return (name) => nul(name);
      default: {
        const other = rng.bytes(12);
        return (name) => objectId(name, other);
      }
    }
  });
  return (name) => arr(name, ...items);
}

/** A present value for `slot`: mostly on-type, sometimes anything. */
function slotItem(
  rng: Rng,
  model: TransformModel | null,
  slot: SlotModel,
  sample: () => number,
  currencies: ReadonlySet<string>,
  depth: number,
): Item {
  if (!clean && rng.chance(0.06)) return anyValue(rng, sample, 1);
  if (rng.chance(0.08)) return (name) => nul(name);
  const shape = slot.shape;
  switch (shape.kind) {
    case "id":
      throw new Error("the id is generated on its own");
    case "scalar":
      return scalarItem(rng, slot, sample, currencies);
    case "tagged": {
      if (shape.numeric) return numericItem(rng, sample);
      switch (rng.int(0, 5)) {
        case 0: {
          const bytes = rng.bytes(12);
          return (name) => objectId(name, bytes);
        }
        case 1:
          return (name) => bool(name, 1);
        case 2: {
          const ms = millis(rng);
          return (name) => date(name, ms);
        }
        case 3:
          return numericItem(rng, sample);
        default: {
          const bytes = stringBytes(rng);
          return (name) => str(name, bytes);
        }
      }
    }
    case "money-text": {
      if (shape.tag !== null && rng.chance(0.4)) return numericItem(rng, sample);
      const text = rng.pick(MONEY_TEXTS);
      return (name) => str(name, text);
    }
    case "structured": {
      if (model?.linkField === slot.name && rng.chance(0.7)) {
        return linkedIdsItem(rng);
      }
      if (shape.copies.length > 0 && rng.chance(0.6)) {
        // A Mixed money leaf's copy is of its own value: the value is money.
        if (shape.copies.some((copy) => copy.below.length === 0)) {
          const value = sample();
          return (name) => double(name, value);
        }
        const fields = shape.copies.map((copy) => {
          const value = sample();
          return double(copy.below[copy.below.length - 1]!, value);
        });
        return (name) => sub(name, ...fields);
      }
      if (clean) {
        const text = `v${rng.int(0, 9)}`;
        return rng.chance(0.5)
          ? (name) => sub(name, str("k", text), int32("n", 1))
          : (name) => arr(name, (i) => str(i, text));
      }
      if (rng.chance(0.15)) {
        const empty = rng.int(0, 2);
        return (name) =>
          empty === 0 ? str(name, "") : empty === 1 ? arr(name) : sub(name);
      }
      return anyValue(rng, sample, 2);
    }
    case "children": {
      if (rng.chance(0.1)) return (name) => arr(name);
      const child = shape.child;
      const childCurrencies = currencyNames(child.slots);
      const items: Item[] = Array.from({ length: rng.int(1, 4) }, () => {
        if (!clean && rng.chance(0.05)) return anyValue(rng, sample, 0);
        if (child.scalarElement) {
          return slotItem(rng, null, child.slots[0]!, sample, childCurrencies, depth + 1);
        }
        const body = fieldsFor(rng, null, child.slots, sample, childCurrencies, depth + 1);
        return (name) => element(BSON_TYPE.object, name, doc(...body));
      });
      if (!clean && rng.chance(0.05) && items.length > 1) {
        const body = doc(...items.map((item, i) => item(String(items.length - 1 - i))));
        return (name) => element(BSON_TYPE.array, name, body);
      }
      return (name) => arr(name, ...items);
    }
  }
}

function currencyNames(slots: readonly SlotModel[]): Set<string> {
  return new Set(
    slots.flatMap((slot) =>
      slot.money?.currency?.length === 1 && !slot.money.currencyFromRoot
        ? [slot.money.currency[0]!]
        : [],
    ),
  );
}

function shuffle<T>(rng: Rng, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = rng.int(0, i);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

/**
 * The elements of one (sub)document for `slots`: each slot missing, null,
 * on-type or off-type; a few undeclared names, regular and irregular; now and
 * then a duplicate; and, half the time, a shuffled order.
 */
function fieldsFor(
  rng: Rng,
  model: TransformModel | null,
  slots: readonly SlotModel[],
  sample: () => number,
  currencies: ReadonlySet<string>,
  depth: number,
): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const slot of slots) {
    if (slot.shape.kind === "id" || rng.chance(0.3)) continue;
    out.push(slotItem(rng, model, slot, sample, currencies, depth)(slot.nameBytes));
  }
  const extras = rng.int(0, slots.length <= 1 ? 6 : 2);
  for (let i = 0; i < extras; i += 1) {
    if (clean) {
      const value = rng.int(0, 99);
      out.push(int32(`extra_${i}`, value));
    } else {
      out.push(anyValue(rng, sample, 2)(rng.pick(EXTRA_NAMES)));
    }
  }
  if (clean) return out;
  if (out.length > 0 && rng.chance(0.08)) {
    out.splice(rng.int(0, out.length), 0, out[rng.int(0, out.length - 1)]!);
  }
  return rng.chance(0.5) ? shuffle(rng, out) : out;
}

function idItem(rng: Rng, slot: SlotModel, sample: () => number): Item {
  const shape = slot.shape;
  if (shape.kind !== "id") throw new Error("not the id slot");
  const bytes = rng.bytes(12);
  if (shape.tag === null && (clean || !rng.chance(0.03))) {
    const text = `id${rng.int(0, 1e6)}`;
    return shape.declared === BSON_TYPE.string
      ? (name) => str(name, text)
      : (name) => objectId(name, bytes);
  }
  switch (rng.int(0, 8)) {
    case 0:
      return (name) => objectId(name, bytes);
    case 1:
      return (name) => str(name, "canary-string-id");
    case 2: {
      const value = int32Value(rng);
      return (name) => int32(name, value);
    }
    case 3: {
      const value = int64Value(rng);
      return (name) => int64(name, value);
    }
    case 4: {
      const value = sample();
      return (name) => double(name, value);
    }
    case 5:
      return (name) => sub(name, int32("a", 1), str("b", "x"));
    case 6: {
      const ms = millis(rng);
      return (name) => date(name, ms);
    }
    case 7: {
      // The hex of an ObjectId as a string: refused by an ObjectId key
      // ('id-ambiguous'), carried by a tagged one.
      let hex = "";
      for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
      return (name) => str(name, hex);
    }
    default:
      // Invalid UTF-8: no canonical key text, refused ('id-unrepresentable').
      return (name) => str(name, Uint8Array.from([0x69, 0xff]));
  }
}

/** One raw document for `model`, covering every case the codec routes. */
export function generateDocument(rng: Rng, model: TransformModel): Uint8Array {
  clean = rng.chance(0.25);
  try {
    return documentFor(rng, model);
  } finally {
    clean = false;
  }
}

function documentFor(rng: Rng, model: TransformModel): Uint8Array {
  const draw = createDoubleSampler(rng.u32());
  // A clean document has only the canonical NaN, the one PG float8 keeps.
  const sample = clean
    ? () => {
        const value = draw();
        return Number.isNaN(value) ? Number.NaN : value;
      }
    : draw;
  const id = idItem(rng, model.slots[0]!, sample)("_id");
  const fields = fieldsFor(
    rng,
    model,
    model.slots,
    sample,
    currencyNames(model.slots),
    0,
  );
  if (clean) return doc(id, ...fields);
  if (rng.chance(0.02)) fields.push(idItem(rng, model.slots[0]!, sample)("_id"));
  if (rng.chance(0.1)) {
    fields.splice(rng.int(0, fields.length), 0, id);
    return doc(...fields);
  }
  return doc(id, ...fields);
}

// ------------------------------------------------------------ edge classes

/**
 * The edge classes the all-contracts sweep runs on every contract (#3025),
 * each one way a stored value or name can differ from what its column holds.
 */
export const EDGE_CLASSES = [
  "null",
  "missing",
  "int32",
  "double",
  "int64",
  "neg-zero",
  "nan",
  "infinity",
  "duplicate-key",
  "undeclared-key",
  "dollar-key",
  "dotted-key",
  "invalid-utf8",
  "nul",
  "binary-subtype",
  "decimal128",
  "date-range",
  "money-edge",
] as const;

export type EdgeClass = (typeof EDGE_CLASSES)[number];

export interface EdgeDocument {
  readonly edge: EdgeClass;
  /**
   * 'typed': the class's values in the slots whose column can hold their
   * type, inside subdocuments and child elements too. 'spread': in every
   * field whatever its type, and in undeclared fields, arrays and
   * subdocuments beside them, so a contract with no slot of the class's type
   * still carries it through the codec.
   */
  readonly variant: "typed" | "spread";
  readonly raw: Uint8Array;
}

/** Starts every edge text value: low-entropy, and easy to look for in an output. */
export const EDGE_TEXT_PREFIX = "d2edge-";

type KeyClass = "undeclared-key" | "dollar-key" | "dotted-key";

const INT32_SPLITS = [0, 1, -1, 5, 2 ** 31 - 1, -(2 ** 31)];
/** The Int32 and Int64 values again as Double: the split the codec must keep. */
const DOUBLE_SPLITS = [0, 1, -1, 5, 2 ** 31 - 1, -(2 ** 31), 2 ** 31, 2 ** 53];
const INT64_SPLITS = [0n, 1n, -1n, 5n, 2n ** 31n, 2n ** 53n + 1n, -(2n ** 63n), 2n ** 63n - 1n];
const NEG_ZERO_BITS = 0x8000000000000000n;
/** Quiet, negative, signalling and full-payload NaNs; PG float8 keeps only the first. */
const NAN_BITS = [0x7ff8000000000000n, 0xfff8000000000000n, 0x7ff0000000000001n, 0x7fffffffffffffffn];
const INFINITY_BITS = [0x7ff0000000000000n, 0xfff0000000000000n];
/** A dangling lead byte, a lone 0xff, a UTF-16 surrogate and an overlong '/'. */
const INVALID_UTF8 = [[0x61, 0xc3, 0x28], [0xff], [0xed, 0xa0, 0x80], [0xc0, 0xaf]];
const WITH_NUL = [[0x61, 0x00, 0x62], [0x00], [0x00, 0x00]];
const BINARY_SUBTYPES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 0x80, 0xff];
const BINARY_PAYLOADS = [[], [0x01, 0x02, 0x03], Array.from({ length: 16 }, (_, i) => i)];
const EDGE_DECIMALS = [
  "0",
  "-0",
  "1.50",
  "-12.345",
  "1E+3",
  "0.000001",
  "NaN",
  "Infinity",
  "-Infinity",
  "9.999999999999999999999999999999999E+6144",
  "1E-6176",
];
/** A coefficient of 10^34, one above the largest canonical one: it reads as 0. */
const NON_CANONICAL_DECIMAL = [0, 0, 0, 0, 0x64, 0x8e, 0x8d, 0x37, 0xc0, 0x87, 0xad, 0xbe, 0x09, 0xed, 0x41, 0x30];
/** PG timestamptz's bounds and one past, JS Date's bound plus one, Int64's bounds, -1 ms. */
const EDGE_MILLIS = [
  -210_866_803_200_000n,
  9_224_318_016_000_000n - 1n,
  9_224_318_016_000_000n,
  8_640_000_000_000_001n,
  -(2n ** 63n),
  2n ** 63n - 1n,
  -1n,
];
/** Doubles money columns are known to hold or to break on (packages/money's edges). */
const MONEY_DOUBLES = [
  0.1 + 0.2,
  1.005,
  -0.005,
  0.01,
  19.999999999,
  1e21,
  1e-7,
  Number.MIN_VALUE,
  Number.MAX_VALUE,
  2 ** 53,
  2 ** 53 + 2,
  5e7 * 0.07,
  -0,
];
const KEY_NAMES: Readonly<Record<KeyClass, readonly Name[]>> = {
  "undeclared-key": ["note", "legacyFlag", "12", "0", "__proto__", "", utf8("ชื่อ"), Uint8Array.from([0xff, 0x61])],
  "dollar-key": ["$x", "$numberInt", "$oid", "$date", "$"],
  "dotted-key": ["a.b", "x.y.z", ".", "a.", ".b"],
};
const NUMERIC_TYPES: ReadonlySet<number> = new Set([
  BSON_TYPE.double,
  BSON_TYPE.int,
  BSON_TYPE.long,
  BSON_TYPE.decimal,
]);

const isKeyClass = (edge: EdgeClass): edge is KeyClass => edge in KEY_NAMES;

const textBytes = (k: number) => utf8(`${EDGE_TEXT_PREFIX}${k}`);

/** The BSON type of a value class's values; null for the classes about presence or names. */
function classType(edge: EdgeClass): number | null {
  switch (edge) {
    case "int32":
      return BSON_TYPE.int;
    case "double":
    case "neg-zero":
    case "nan":
    case "infinity":
    case "money-edge":
      return BSON_TYPE.double;
    case "int64":
      return BSON_TYPE.long;
    case "invalid-utf8":
    case "nul":
      return BSON_TYPE.string;
    case "binary-subtype":
      return BSON_TYPE.binData;
    case "decimal128":
      return BSON_TYPE.decimal;
    case "date-range":
      return BSON_TYPE.date;
    default:
      return null;
  }
}

/** Every value of a value class; `textType` respells text as a symbol or code. */
function classValues(edge: EdgeClass, textType: number = BSON_TYPE.string): Item[] {
  const text = (bytes: readonly number[]): Item =>
    textType === BSON_TYPE.symbol
      ? (name) => symbol(name, bytes)
      : textType === BSON_TYPE.javascript
        ? (name) => code(name, bytes)
        : (name) => str(name, bytes);
  switch (edge) {
    case "int32":
      return INT32_SPLITS.map((value) => (name) => int32(name, value));
    case "double":
      return DOUBLE_SPLITS.map((value) => (name) => double(name, value));
    case "int64":
      return INT64_SPLITS.map((value) => (name) => int64(name, value));
    case "neg-zero":
      return [(name) => doubleBits(name, NEG_ZERO_BITS)];
    case "nan":
      return NAN_BITS.map((bits) => (name) => doubleBits(name, bits));
    case "infinity":
      return INFINITY_BITS.map((bits) => (name) => doubleBits(name, bits));
    case "invalid-utf8":
      return INVALID_UTF8.map(text);
    case "nul":
      return WITH_NUL.map(text);
    case "binary-subtype":
      return BINARY_SUBTYPES.map((subtype, i) => {
        const payload = BINARY_PAYLOADS[i % BINARY_PAYLOADS.length]!;
        return (name) => binary(name, subtype, payload);
      });
    case "decimal128":
      return [
        ...EDGE_DECIMALS.map((value) => Uint8Array.from(Decimal128.fromString(value).bytes)),
        Uint8Array.from(NON_CANONICAL_DECIMAL),
      ].map((bytes) => (name) => decimal128(name, bytes));
    case "date-range":
      return EDGE_MILLIS.map((ms) => (name) => date(name, ms));
    case "money-edge":
      return MONEY_DOUBLES.map((value) => (name) => double(name, value));
    case "null":
      return [(name) => nul(name)];
    default:
      return [];
  }
}

/** Whether a slot's typed cells can hold a value of BSON `type` (anything else goes verbatim). */
function holds(slot: SlotModel, type: number): boolean {
  const shape = slot.shape;
  switch (shape.kind) {
    case "scalar":
      return shape.type === type ||
        (type === BSON_TYPE.string &&
          (shape.type === BSON_TYPE.symbol || shape.type === BSON_TYPE.javascript));
    case "tagged":
      return !shape.numeric || NUMERIC_TYPES.has(type);
    case "money-text":
      return type === BSON_TYPE.string || (shape.tag !== null && NUMERIC_TYPES.has(type));
    default:
      return false;
  }
}

/** An ordinary on-type value for `slot`: what the classes about names and keys carry. */
function plainItem(slot: SlotModel, k: number, currencies: ReadonlySet<string>): Item {
  const shape = slot.shape;
  const text = textBytes(k);
  switch (shape.kind) {
    case "id":
      throw new Error("the id is generated on its own");
    case "scalar": {
      if (currencies.has(slot.name) && shape.sql === "text") return (name) => str(name, "THB");
      switch (shape.type) {
        case BSON_TYPE.objectId: {
          const bytes = [0x64, 0x32, 0x65, 0x64, 0, 0, 0, 0, 0, 0, (k >> 8) & 0xff, k & 0xff];
          return (name) => objectId(name, bytes);
        }
        case BSON_TYPE.symbol:
          return (name) => symbol(name, text);
        case BSON_TYPE.javascript:
          return (name) => code(name, text);
        case BSON_TYPE.regex:
          return (name) => regex(name, "^d2edge", "i");
        case BSON_TYPE.int:
          return (name) => int32(name, k);
        case BSON_TYPE.long:
          return (name) => int64(name, BigInt(k));
        case BSON_TYPE.timestamp:
          return (name) => timestamp(name, BigInt(k));
        case BSON_TYPE.double:
          return (name) => double(name, k + 0.5);
        case BSON_TYPE.decimal: {
          const bytes = Uint8Array.from(Decimal128.fromString("1.50").bytes);
          return (name) => decimal128(name, bytes);
        }
        case BSON_TYPE.bool:
          return (name) => bool(name, 1);
        case BSON_TYPE.date:
          return (name) => date(name, 1_767_225_600_000n + BigInt(k) * 1000n);
        case BSON_TYPE.binData:
          return (name) => binary(name, 0, [k & 0xff]);
        default:
          return (name) => str(name, text);
      }
    }
    case "tagged":
      return shape.numeric ? (name) => double(name, k + 0.25) : (name) => str(name, text);
    case "money-text":
      return (name) => str(name, "12.50");
    case "structured":
      return (name) => sub(name, str("k", text));
    case "children": {
      const child = shape.child;
      if (child.scalarElement) {
        return (name) => arr(name, plainItem(child.slots[0]!, k, new Set()));
      }
      const body = child.slots.map((leaf, i) =>
        plainItem(leaf, k + i, currencyNames(child.slots))(leaf.nameBytes),
      );
      return (name) => arr(name, (i) => sub(i, ...body));
    }
  }
}

/** The money-edge class's value for a money slot, or for a currency beside one. */
function moneyItem(slot: SlotModel, k: number, currencies: ReadonlySet<string>): Item {
  if (currencies.has(slot.name) && holds(slot, BSON_TYPE.string)) {
    const currency = CURRENCIES[k % CURRENCIES.length]!;
    return (name) => str(name, currency);
  }
  if (slot.money === null) return plainItem(slot, k, currencies);
  const value = MONEY_DOUBLES[k % MONEY_DOUBLES.length]!;
  if (slot.shape.kind === "money-text" && (slot.shape.tag === null || k % 2 === 1)) {
    const text = MONEY_TEXTS[k % MONEY_TEXTS.length]!;
    return (name) => str(name, text);
  }
  if (holds(slot, BSON_TYPE.double)) return (name) => double(name, value);
  if (holds(slot, BSON_TYPE.int)) return (name) => int32(name, INT32_SPLITS[k % INT32_SPLITS.length]!);
  if (holds(slot, BSON_TYPE.long)) return (name) => int64(name, INT64_SPLITS[k % INT64_SPLITS.length]!);
  return plainItem(slot, k, currencies);
}

/** One edge class's value for one slot, or undefined to leave the slot out. */
function edgeItem(
  edge: EdgeClass,
  variant: EdgeDocument["variant"],
  slot: SlotModel,
  k: number,
  currencies: ReadonlySet<string>,
): Item | undefined {
  const shape = slot.shape;
  if (edge === "missing") {
    // Missing at the top here; 'typed' also leaves every child field out.
    if (variant === "spread") return undefined;
    if (shape.kind === "structured") return (name) => sub(name);
    if (shape.kind === "children") {
      return shape.child.scalarElement ? (name) => arr(name) : (name) => arr(name, (i) => sub(i));
    }
    return undefined;
  }
  if (edge === "duplicate-key" || isKeyClass(edge)) {
    if (variant === "typed" || (shape.kind !== "structured" && shape.kind !== "children")) {
      return plainItem(slot, k, currencies);
    }
    // 'spread' carries the names inside subdocuments and child elements too.
    if (shape.kind === "structured") {
      const body = plainExtras(edge, k);
      return (name) => sub(name, ...body);
    }
    const child = shape.child;
    if (child.scalarElement) return plainItem(slot, k, currencies);
    const body = edgeFields(edge, "typed", child.slots, k, currencyNames(child.slots));
    return (name) => arr(name, (i) => sub(i, ...body));
  }
  const nested = shape.kind === "structured" || shape.kind === "children";
  // Null fits every column; 'typed' also puts it inside subdocuments and child elements.
  if (variant === "spread" || (edge === "null" && !nested)) {
    const values = classValues(edge);
    return values[k % values.length]!;
  }
  if (edge === "money-edge" && !nested) {
    return moneyItem(slot, k, currencies);
  }
  switch (shape.kind) {
    case "id":
      throw new Error("the id is generated on its own");
    case "structured": {
      // Mixed holds anything: every value of the class, plus the money copies.
      const values = classValues(edge);
      // A Mixed money leaf's copy is of its own value: the class's money
      // double, else one of its values.
      if (shape.copies.some((copy) => copy.below.length === 0)) {
        return edge === "money-edge"
          ? (name) => double(name, MONEY_DOUBLES[k % MONEY_DOUBLES.length]!)
          : values[k % values.length]!;
      }
      const fields = values.map((item, i) => item(`v${i}`));
      const copies = shape.copies.map((copy, i) => {
        const value =
          edge === "money-edge" ? MONEY_DOUBLES[(k + i) % MONEY_DOUBLES.length]! : null;
        const name = copy.below[copy.below.length - 1]!;
        return value === null ? values[(k + i) % values.length]!(name) : double(name, value);
      });
      return (name) => sub(name, ...copies, ...fields);
    }
    case "children": {
      const child = shape.child;
      const childCurrencies = currencyNames(child.slots);
      const items: Item[] = [0, 1].map((j) => {
        if (child.scalarElement) {
          return edgeItem(edge, "typed", child.slots[0]!, k + j, childCurrencies) ??
            plainItem(child.slots[0]!, k + j, childCurrencies);
        }
        const body = edgeFields(edge, "typed", child.slots, k + j, childCurrencies);
        return (name) => sub(name, ...body);
      });
      return (name) => arr(name, ...items);
    }
    default: {
      const type = classType(edge)!;
      if (!holds(slot, type)) return undefined;
      const textType = shape.kind === "scalar" ? shape.type : BSON_TYPE.string;
      if (shape.kind === "scalar" && shape.type === BSON_TYPE.regex) {
        // A pattern is a C string: invalid UTF-8 fits, a NUL does not.
        if (edge !== "invalid-utf8") return undefined;
        const pattern = INVALID_UTF8[k % INVALID_UTF8.length]!;
        return (name) => regex(name, pattern, "i");
      }
      const values = classValues(edge, textType);
      return values[k % values.length]!;
    }
  }
}

/**
 * Undeclared fields with the key classes' names, or one undeclared name twice:
 * a contract with no paths still carries a duplicate, through the envelope.
 */
function plainExtras(edge: KeyClass | "duplicate-key", k: number): Uint8Array[] {
  const names = isKeyClass(edge) ? KEY_NAMES[edge] : [`${EDGE_TEXT_PREFIX}dup`, `${EDGE_TEXT_PREFIX}dup`];
  return names.map((name, i) => str(name, textBytes(k + i)));
}

export interface EdgeOptions {
  /**
   * Top-level fields whose value must differ in every document and be stored
   * in its column (a unique index's keys, the link-owner field, a key I3
   * groups money by): each takes an ordinary value numbered by its document
   * instead of the class's, so a target with its uniques built still loads
   * every edge document. The numbers start at DISTINCT_BASE, clear of the
   * synthetic seed's indexes.
   */
  readonly distinct?: ReadonlySet<string>;
  /**
   * Money slots and their currency fields, at any depth, keep values their
   * columns hold: a money slot takes only its column's types and no twin,
   * a currency an ordinary currency. The loader's I3 fails a document closed
   * when a money value or its currency sits only in the fidelity columns;
   * the sweep spec leaves this off, so the codec still meets every class in
   * every money slot.
   */
  readonly moneyInColumn?: boolean;
}

/** Set for the length of one edgeDocuments call (EdgeOptions.moneyInColumn). */
let moneyInColumn = false;

/** Where `distinct` values start: above every index the synthetic seed writes. */
const DISTINCT_BASE = 1000;

/** Whether a slot holds money: itself, a field of its elements, or a copy below it. */
function holdsMoney(slot: SlotModel): boolean {
  const shape = slot.shape;
  if (slot.money !== null) return true;
  if (shape.kind === "children") return shape.child.slots.some(holdsMoney);
  return shape.kind === "structured" && shape.copies.length > 0;
}

/**
 * The fields of one (sub)document for `slots` under one class and variant.
 * A `distinct` slot takes an ordinary value numbered by `k` instead, once.
 */
function edgeFields(
  edge: EdgeClass,
  variant: EdgeDocument["variant"],
  slots: readonly SlotModel[],
  k: number,
  currencies: ReadonlySet<string>,
  distinct: ReadonlySet<string> = new Set(),
): Uint8Array[] {
  const out: Uint8Array[] = [];
  const twins: Uint8Array[] = [];
  slots.forEach((slot, i) => {
    if (slot.shape.kind === "id") return;
    if (distinct.has(slot.name)) {
      out.push(plainItem(slot, DISTINCT_BASE + k, currencies)(slot.nameBytes));
      return;
    }
    // I3 reads a money value, and the currency it is summed under, from their
    // columns; a twin moves the field, and any money below it, to the extras.
    if (moneyInColumn && currencies.has(slot.name)) {
      out.push(moneyItem(slot, k + i, currencies)(slot.nameBytes));
      return;
    }
    const money = moneyInColumn && holdsMoney(slot);
    const item = edgeItem(edge, money ? "typed" : variant, slot, k + i, currencies);
    if (item === undefined) return;
    out.push(item(slot.nameBytes));
    if (edge !== "duplicate-key" || money) return;
    // The same name again with another value: beside it, or after all others.
    const twin = edgeItem(edge, "typed", slot, k + i + 1, currencies) ?? item;
    (variant === "typed" ? out : twins).push(twin(slot.nameBytes));
  });
  if (edge === "duplicate-key" || isKeyClass(edge)) out.push(...plainExtras(edge, k));
  return [...out, ...twins];
}

/**
 * The 'spread' variant's undeclared fields: every value of the class on its
 * own, then all of them in one array and in one subdocument.
 */
function spreadExtras(edge: EdgeClass): Uint8Array[] {
  const values = classValues(edge);
  if (values.length === 0) return [];
  return [
    ...values.map((item, i) => item(`edge_${i}`)),
    arr("edge_array", ...values),
    sub("edge_doc", ...values.map((item, i) => item(`v${i}`))),
  ];
}

function edgeId(model: TransformModel, n: number): Uint8Array {
  const shape = model.slots[0]!.shape;
  if (shape.kind === "id" && shape.tag === null && shape.declared === BSON_TYPE.string) {
    return str("_id", `${EDGE_TEXT_PREFIX}id-${n}`);
  }
  return objectId("_id", [0x64, 0x32, 0x65, 0x64, 0, 0, 0, 0, 0, 0, (n >> 8) & 0xff, n & 0xff]);
}

/**
 * Deterministic documents for `model`, two per edge class ('typed' then
 * 'spread', in EDGE_CLASSES order), each with its own _id of the key's
 * declared type, so none is refused. Every value is a fixed literal.
 */
export function edgeDocuments(model: TransformModel, options: EdgeOptions = {}): EdgeDocument[] {
  const currencies = currencyNames(model.slots);
  const out: EdgeDocument[] = [];
  moneyInColumn = options.moneyInColumn ?? false;
  try {
    for (const edge of EDGE_CLASSES) {
      for (const variant of ["typed", "spread"] as const) {
        const id = edgeId(model, out.length);
        const fields = edgeFields(edge, variant, model.slots, out.length, currencies, options.distinct);
        const extras = variant === "spread" ? spreadExtras(edge) : [];
        out.push({ edge, variant, raw: doc(id, ...fields, ...extras) });
      }
    }
  } finally {
    moneyInColumn = false;
  }
  return out;
}

// --------------------------------------------------------- PG-native rows

const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;

function int64Bits(rng: Rng): bigint {
  return BigInt.asIntN(64, (BigInt(rng.u32()) << 32n) | BigInt(rng.u32()));
}

function nativeText(rng: Rng): string {
  return rng.pick(["", "สวัสดี", "💸", "plain", "a/b", `t${rng.int(0, 999)}`]);
}

/** Epoch µs as a PG-native writer holds them, before truncation. */
function nativeMicros(rng: Rng): bigint {
  const ms = BigInt(rng.int(-62_135_596_800, 253_402_300_799)) * 1000n;
  return ms * 1000n + BigInt(rng.int(-999_999, 999_999));
}

function shortest(value: number): { text: string; negZero: boolean } {
  const { kind, text } = toShortestDecimal(Number.isNaN(value) ? Number.NaN : value);
  if (kind === "nan") return { text: "NaN", negZero: false };
  if (kind === "pos_inf") return { text: "Infinity", negZero: false };
  if (kind === "neg_inf") return { text: "-Infinity", negZero: false };
  return { text: text!, negZero: kind === "neg_zero" };
}

const NATIVE_DECIMALS = ["0", "1.50", "-12.345", "100", "0.000001", "NaN"];
const CANONICAL_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;

function hexId(rng: Rng): string {
  return newObjectId(rng.int(0, 2 ** 32 - 1) * 1000).toHexString();
}

/** A typed value in canonical cell form for a numeric __t. */
function nativeNumeric(rng: Rng, sample: () => number): { tag: number; text: string; negZero: boolean } {
  switch (rng.int(0, 3)) {
    case 0:
      return { tag: BSON_TYPE.int, text: String(rng.int(INT32_MIN, INT32_MAX)), negZero: false };
    case 1:
      return { tag: BSON_TYPE.long, text: String(int64Bits(rng)), negZero: false };
    case 2:
      return { tag: BSON_TYPE.decimal, text: rng.pick(NATIVE_DECIMALS), negZero: false };
    default:
      return { tag: BSON_TYPE.double, ...shortest(sample()) };
  }
}

/**
 * Cells for one slot as a PG-native writer would leave them: typed cells only,
 * timestamps truncated to the millisecond. Returns whether the field is
 * present and whether it is an explicit null.
 */
function nativeSlot(
  rng: Rng,
  slot: SlotModel,
  cells: Record<string, PgCell>,
  sample: () => number,
  children: PgRow[],
  parentId: string,
  required = false,
): "missing" | "null" | "value" {
  for (const column of slot.columns) cells[column] = null;
  const shape = slot.shape;
  const roll = rng.int(required ? 3 : 0, 9);
  const presence = roll < 3 ? "missing" : roll < 4 ? "null" : "value";
  switch (shape.kind) {
    case "id":
      throw new Error("the id is generated on its own");
    case "scalar": {
      if (presence !== "value") return presence;
      const set = (cell: PgCell) => {
        cells[shape.column] = cell;
      };
      switch (shape.sql) {
        case "objectId":
          set(hexId(rng));
          break;
        case "text":
          if (shape.type === BSON_TYPE.regex) {
            set(`/${rng.pick(["a+b", "a/b"])}/${rng.pick(["", "i", "imsx"])}`);
          } else {
            set(nativeText(rng));
          }
          break;
        case "integer":
          set(rng.int(INT32_MIN, INT32_MAX));
          break;
        case "bigint":
          set(int64Bits(rng));
          break;
        case "double": {
          const value = sample();
          set(Number.isNaN(value) ? Number.NaN : value);
          break;
        }
        case "numeric":
          if (shape.type === BSON_TYPE.decimal) {
            set(rng.pick(NATIVE_DECIMALS));
          } else {
            const { text, negZero } = shortest(sample());
            set(text);
            if (negZero) cells[negZeroCell(shape.column)] = true;
          }
          break;
        case "boolean":
          set(rng.chance(0.5));
          break;
        case "timestamptz":
          set(truncateToMillis(nativeMicros(rng)));
          break;
        case "bytea":
          set(rng.bytes(rng.int(0, 8)));
          break;
      }
      return "value";
    }
    case "tagged": {
      if (presence === "missing") return presence;
      if (presence === "null") {
        cells[shape.tag] = BSON_TYPE.null;
        return presence;
      }
      let value: { tag: number; text: string; negZero: boolean };
      if (shape.numeric || rng.chance(0.3)) {
        value = nativeNumeric(rng, sample);
      } else {
        value = rng.pick([
          { tag: BSON_TYPE.string, text: nativeText(rng), negZero: false },
          { tag: BSON_TYPE.objectId, text: hexId(rng), negZero: false },
          { tag: BSON_TYPE.bool, text: "true", negZero: false },
          {
            tag: BSON_TYPE.date,
            text: String(truncateToMillis(nativeMicros(rng)) / 1000n),
            negZero: false,
          },
        ]);
      }
      cells[shape.tag] = value.tag;
      cells[shape.column] = value.text;
      if (value.negZero) cells[negZeroCell(shape.column)] = true;
      return "value";
    }
    case "money-text": {
      if (presence === "missing") return presence;
      if (presence === "null") {
        if (shape.tag !== null) cells[shape.tag] = BSON_TYPE.null;
        return presence;
      }
      let text = rng.pick(["123.45", "1000", "0", "01.50", "abc", "-7"]);
      if (shape.tag !== null) {
        cells[shape.tag] = BSON_TYPE.string;
        if (rng.chance(0.4)) {
          text = String(rng.int(INT32_MIN, INT32_MAX));
          cells[shape.tag] = BSON_TYPE.int;
        }
      }
      cells[shape.text] = text;
      cells[shape.numeric] =
        CANONICAL_DECIMAL.test(text) && !(shape.integerOnly && text.includes("."))
          ? text
          : null;
      return "value";
    }
    case "structured": {
      if (shape.state !== null) cells[shape.state] = "missing";
      if (presence === "missing") return presence;
      if (presence === "null") {
        if (shape.state !== null) cells[shape.state] = "null";
        return presence;
      }
      if (shape.copies.length > 0) {
        if (shape.state !== null) cells[shape.state] = "missing";
        return "missing";
      }
      // A small value, through the fidelity codec a PG-native writer shares.
      const value = rng.chance(0.2)
        ? { type: BSON_TYPE.array, value: arrayBytes([]) }
        : wrapperValue({ k: nativeText(rng) });
      const holder = documentBytes([
        Uint8Array.from([value.type, 0x76, 0x00, ...value.value]),
      ]);
      const cell = encodeValueFidelity(holder, walkDocument(holder)[0]!);
      if (cell.ejson === null) {
        if (shape.state !== null) cells[shape.state] = "missing";
        return "missing";
      }
      cells[shape.ejson] = cell.ejson;
      if (shape.jsonb !== null) cells[shape.jsonb] = derivedJsonb(cell);
      if (shape.state !== null) {
        cells[shape.state] = value.value.length === 5 ? "empty" : "value";
      }
      return "value";
    }
    case "children": {
      cells[shape.state] = presence;
      if (presence !== "value") return presence;
      const child = shape.child;
      const count = rng.int(0, 3);
      if (count === 0) cells[shape.state] = "empty";
      for (let ordinal = 0; ordinal < count; ordinal += 1) {
        const row: Record<string, PgCell> = { parent_id: parentId, ordinal };
        const nulls: string[] = [];
        for (const leaf of child.slots) {
          // A scalar array element is never missing, only null or a value.
          const state = nativeSlot(
            rng,
            leaf,
            row,
            sample,
            children,
            parentId,
            child.scalarElement,
          );
          if (state === "null") nulls.push(leaf.name);
        }
        row._null_present = nulls;
        row._extra_ejson = null;
        children.push({ table: child.table, cells: row });
      }
      return "value";
    }
  }
}

/**
 * Rows a PG-native writer could produce for `model`: an ObjectId from ids.ts,
 * µs timestamps already truncated, no fidelity columns, fields in layout
 * order (the order toMongo writes and toPg reads back without a record).
 */
export function generateNativeRows(rng: Rng, model: TransformModel): PgRows {
  const sample = createDoubleSampler(rng.u32());
  const cells: Record<string, PgCell> = {};
  const idShape = model.slots[0]!.shape;
  if (idShape.kind !== "id" || idShape.tag !== null) {
    throw new Error("PG-native rows need a scalar _id");
  }
  const parentId =
    idShape.declared === BSON_TYPE.string ? `id${rng.int(0, 1e6)}` : hexId(rng);
  cells[idShape.column] = parentId;
  const nulls: string[] = [];
  const children: PgRow[] = [];
  for (const slot of model.slots.slice(1)) {
    if (slot.name === model.linkField) {
      // users: no linked ids, so the link-owner rows stay empty.
      nativeSlotAbsent(slot, cells);
      continue;
    }
    const state = nativeSlot(rng, slot, cells, sample, children, parentId);
    const tracked = slot.shape.kind !== "children" &&
      !(slot.shape.kind === "structured" && slot.shape.state !== null);
    if (state === "null" && tracked) nulls.push(slot.name);
  }
  cells._null_present = nulls;
  cells._extra_ejson = null;
  cells._extra = null;
  const ttl = model.ttl;
  if (ttl?.kind === "field") {
    // The indexed field's typed cell plus expireAfterSeconds, as toPg derives it.
    const source = model.slots.find((slot) => slot.name === ttl.segments[0]);
    const shape = source?.shape;
    const value = shape?.kind === "scalar" ? cells[shape.column] : null;
    cells[TTL_COLUMN] =
      typeof value === "bigint" &&
      shape?.kind === "scalar" &&
      shape.sql === "timestamptz" &&
      ttl.segments.length === 1
        ? dateCell(value / 1000n + ttl.offsetMicros / 1000n)
        : null;
  }
  return {
    parent: { table: model.table, cells },
    children,
    linkOwners: [],
    linkCounts: null,
    anomalies: [],
  };
}

function nativeSlotAbsent(slot: SlotModel, cells: Record<string, PgCell>): void {
  for (const column of slot.columns) cells[column] = null;
  const shape = slot.shape;
  if (shape.kind === "structured" && shape.state !== null) cells[shape.state] = "missing";
  if (shape.kind === "children") cells[shape.state] = "missing";
}
