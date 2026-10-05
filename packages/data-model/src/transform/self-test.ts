// Startup self-test for the transforms' decoder (#3025, plan section 0.1).
//
// Before a run touches a document, the bson in use decodes seven hand-built
// fixtures under READ_OPTIONS and must keep every class a promoted decode
// would lose: Int32 5 and Double 5.0 apart, the sign of -0.0, NaN, an Int64
// above 2^53, the regex flags 'sx' and binary subtype 4. Each decoded fixture
// must also serialize back to the exact fixture bytes.
//
// The bson namespace is a parameter so the same check runs on the copy each
// mongodb driver loads. Classes are taken from that namespace, never from
// this module's import: Node loads bson's CommonJS build for the drivers and
// its ESM build here, and instanceof does not cross the two.
//
// The result names BSON classes only; the fixtures hold no data.

import { BSON } from "bson";

import { READ_OPTIONS } from "./read-options.ts";

export interface SelfTestResult {
  readonly ok: boolean;
  /** The class each fixture decoded to, in fixture order. */
  readonly types: readonly string[];
}

type Bson = typeof BSON;

interface Fixture {
  readonly type: string;
  readonly bytes: Uint8Array;
  /** Whether the decoded value is the fixture's class and value. */
  readonly holds: (value: unknown, bson: Bson) => boolean;
}

const LONG_ABOVE_2_53 = 2n ** 53n + 1n;
const UUID_BYTES = Uint8Array.from({ length: 16 }, (_, i) => i);

function bytesOf(size: number, write: (view: DataView) => void): Uint8Array {
  const out = new Uint8Array(size);
  write(new DataView(out.buffer));
  return out;
}

/** A one-element document `{ v: <value> }` of BSON type `type`. */
function fixtureDocument(type: number, value: Uint8Array): Uint8Array {
  const size = 4 + 1 + 2 + value.length + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  out.set([type, 0x76, 0x00], 4);
  out.set(value, 7);
  return out;
}

const double = (value: number) =>
  fixtureDocument(
    0x01,
    bytesOf(8, (view) => view.setFloat64(0, value, true)),
  );

const isDouble = (
  value: unknown,
  bson: Bson,
): value is InstanceType<Bson["Double"]> => value instanceof bson.Double;

const FIXTURES: readonly Fixture[] = [
  {
    type: "Int32",
    bytes: fixtureDocument(
      0x10,
      bytesOf(4, (view) => view.setInt32(0, 5, true)),
    ),
    holds: (value, bson) => value instanceof bson.Int32 && value.value === 5,
  },
  {
    type: "Double",
    bytes: double(5),
    holds: (value, bson) => isDouble(value, bson) && Object.is(value.value, 5),
  },
  {
    type: "Double(-0)",
    bytes: double(-0),
    holds: (value, bson) => isDouble(value, bson) && Object.is(value.value, -0),
  },
  {
    type: "Double(NaN)",
    // The canonical quiet NaN, 0x7ff8000000000000.
    bytes: double(Number.NaN),
    holds: (value, bson) => isDouble(value, bson) && Number.isNaN(value.value),
  },
  {
    type: "Long",
    bytes: fixtureDocument(
      0x12,
      bytesOf(8, (view) => view.setBigInt64(0, LONG_ABOVE_2_53, true)),
    ),
    holds: (value, bson) =>
      value instanceof bson.Long && value.toBigInt() === LONG_ABOVE_2_53,
  },
  {
    type: "BSONRegExp",
    // Pattern "a", flags "sx", each NUL-terminated.
    bytes: fixtureDocument(0x0b, Uint8Array.from([0x61, 0, 0x73, 0x78, 0])),
    holds: (value, bson) =>
      value instanceof bson.BSONRegExp &&
      value.pattern === "a" &&
      value.options === "sx",
  },
  {
    type: "Binary(4)",
    bytes: fixtureDocument(
      0x05,
      Uint8Array.from([16, 0, 0, 0, 0x04, ...UUID_BYTES]),
    ),
    // bson decodes subtype 4 as UUID, a Binary subclass.
    holds: (value, bson) =>
      value instanceof bson.Binary &&
      value.sub_type === 4 &&
      sameBytes(value.value(), UUID_BYTES),
  },
];

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** The class a decoded value came back as, with -0, NaN and the subtype. */
function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (typeof value !== "object") return typeof value;
  if (value instanceof RegExp) return "RegExp";
  const tagged = value as {
    _bsontype?: unknown;
    value?: unknown;
    sub_type?: unknown;
  };
  switch (tagged._bsontype) {
    case "Double":
      if (Object.is(tagged.value, -0)) return "Double(-0)";
      return Number.isNaN(tagged.value) ? "Double(NaN)" : "Double";
    case "Binary":
      return `Binary(${String(tagged.sub_type)})`;
    case undefined:
      return "object";
    default:
      return String(tagged._bsontype);
  }
}

/**
 * Decode the fixtures with `bson` under READ_OPTIONS. `ok` holds only if
 * every fixture kept its class and value and re-serialized to its own bytes.
 */
export function selfTest(bson: Bson = BSON): SelfTestResult {
  let ok = true;
  const types = FIXTURES.map((fixture) => {
    try {
      const decoded = bson.deserialize(fixture.bytes, READ_OPTIONS);
      const value: unknown = decoded.v;
      const type = typeOf(value);
      if (type !== fixture.type || !fixture.holds(value, bson)) ok = false;
      if (!sameBytes(bson.serialize(decoded), fixture.bytes)) ok = false;
      return type;
    } catch {
      ok = false;
      return "error";
    }
  });
  return { ok, types };
}
