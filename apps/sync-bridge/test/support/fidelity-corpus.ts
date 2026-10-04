// The raw-BSON fidelity corpus (#3018; plan §14.2-B "Fidelity: raw-BSON
// fixtures"), and the raw OP_MSG writer that puts it on rs0 byte for byte.
//
// Every document is built with packages/data-model's raw-bson-writer, because
// the driver's serializer cannot write much of it: deprecated types
// (DBPointer, Undefined), NaN payloads, non-canonical Decimal128 encodings
// or invalid UTF-8. For the same reason the documents go to mongod as an
// OP_MSG of our own over a plain loopback socket, carried in a `documents`
// (or `updates`) sequence exactly as built; the driver never re-serializes
// them.
//
// Each entry is one document whose `_id` comes first, as mongod stores it,
// so the stored bytes are the written bytes. An entry also states what the
// typed path does with its values, carried as extra fields of a siwenonces
// document (the real contract, whose table has `_extra_ejson` but no
// `_extra_bson` until #3026): "exact" when the values have canonical EJSON
// that decodes back to the same bytes, or the halt code the applier stops
// with when they need bytes (data-model transform/fidelity.ts lists why).
//
// Payloads are synthetic and low-entropy on purpose, as the writer's are.
// Nothing here prints a value; errors carry codes, labels and lengths.

import { connect, type Socket } from "node:net";

import { BSON, Decimal128 } from "mongodb";

import {
  arr,
  ascii,
  binary,
  bool,
  code,
  codeWithScope,
  concat,
  date,
  dbPointer,
  decimal128,
  doc,
  double,
  doubleBits,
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
} from "../../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

/** An `_id` value, written under the name it is given. */
type Value = (name: string) => Uint8Array;

/** What the typed path does with an entry's values. */
export type TypedOutcome = "exact" | "column-not-in-ddl";

export interface CorpusEntry {
  /** Stable, unique: the string `_id` of most entries, and the label in every report. */
  readonly label: string;
  /** The `_id` element (named `_id`). */
  readonly id: Uint8Array;
  /** The elements after `_id`, in stored order. */
  readonly fields: readonly Uint8Array[];
  /** The whole document as written: `_id` first. */
  readonly doc: Uint8Array;
  /**
   * The values the typed path carries as extra fields after the siwenonces
   * columns: `fields`, plus the `_id` value as `idValue` when it is not the
   * label string.
   */
  readonly extras: readonly Uint8Array[];
  readonly typed: TypedOutcome;
}

const utf8 = (text: string): number[] => [...Buffer.from(text, "utf8")];
const dec = (text: string): Uint8Array => Decimal128.fromString(text).bytes;
/** 12 synthetic ObjectId bytes from a small number. */
const oid = (n: number): number[] => [0x65, 0xd0, ...new Array<number>(9).fill(0), n];
const filled = (length: number, byte: number): Uint8Array => new Uint8Array(length).fill(byte);

/** 16 MiB, the largest document mongod stores (maxBsonObjectSize). */
export const MAX_BSON = 16 * 1024 * 1024;
/** The near-limit entry's size: room left for the delta test's `touched` and the typed path's columns. */
const NEAR_LIMIT = MAX_BSON - 4096;

function entry(label: string, typed: TypedOutcome, fields: readonly Uint8Array[], id?: Value): CorpusEntry {
  const idElement = id === undefined ? str("_id", label) : id("_id");
  const extras = id === undefined ? fields : [id("idValue"), ...fields];
  return { label, id: idElement, fields, doc: doc(idElement, ...fields), extras, typed };
}

/** `depth` documents, one inside the other, the innermost holding an int32. */
function nested(name: string, depth: number): Uint8Array {
  let inner = int32("leaf", depth);
  for (let level = depth - 1; level >= 1; level -= 1) inner = sub(`d${level}`, inner);
  return sub(name, inner);
}

/** A document of exactly `size` bytes: a label string and one subtype-0 binary. */
function nearLimit(label: string, size: number): CorpusEntry {
  const shell = doc(str("_id", label), binary("blob", 0, []));
  return entry(label, "exact", [binary("blob", 0, filled(size - shell.length, 0x61))]);
}

// Decimal128 bit patterns that Decimal128.fromString never produces: a
// significand past 10^34 - 1 (read as zero) and a second NaN spelling.
const DECIMAL_NONCANONICAL = new Uint8Array([...new Array<number>(14).fill(0xff), 0x41, 0x30]);
const DECIMAL_NAN_PAYLOAD = new Uint8Array([0x01, ...new Array<number>(14).fill(0), 0x7c]);

export const FIDELITY_CORPUS: readonly CorpusEntry[] = [
  // ---------------------------------------------------- every BSON type
  entry("type-double", "exact", [double("v", 1.5)]),
  entry("type-string", "exact", [str("v", utf8("synthetic ข้อความ ✓ 𝄞"))]),
  entry("type-string-nul", "column-not-in-ddl", [str("v", [0x61, 0x00, 0x62])]),
  entry("type-string-invalid-utf8", "column-not-in-ddl", [str("v", [0x61, 0xc3, 0x28, 0xff])]),
  entry("type-object", "exact", [sub("v", int32("a", 1), str("b", "x"))]),
  entry("type-array", "exact", [arr("v", (n) => int32(n, 1), (n) => str(n, "x"), (n) => sub(n, bool("t", 1)))]),
  entry("type-undefined", "column-not-in-ddl", [undef("v")]),
  entry("type-object-id", "exact", [objectId("v", oid(1))]),
  entry("type-bool", "exact", [bool("t", 1), bool("f", 0)]),
  entry("type-date", "exact", [date("epoch", 0n), date("before-1970", -86_400_000n), date("far", 253_402_300_799_999n)]),
  entry("type-date-outside-js", "column-not-in-ddl", [date("v", 9_223_372_036_854_775_807n)]),
  entry("type-null", "exact", [nul("v")]),
  entry("type-regex", "exact", [regex("v", "^synthetic.*$", "imsux")]),
  entry("type-dbpointer", "column-not-in-ddl", [dbPointer("v", "db.coll", oid(2))]),
  entry("type-code", "exact", [code("v", "function () { return 1; }")]),
  entry("type-symbol", "exact", [symbol("v", "synthetic")]),
  entry("type-code-with-scope", "exact", [codeWithScope("v", "x + 1", doc(int32("x", 1)))]),
  entry("type-int32", "exact", [int32("v", -2_147_483_648), int32("w", 2_147_483_647)]),
  entry("type-timestamp", "exact", [sub("v", timestamp("zero", 0n)), timestamp("w", (5n << 32n) | 7n)]),
  entry("type-int64", "exact", [int64("v", -9_223_372_036_854_775_808n), int64("w", 9_223_372_036_854_775_807n)]),
  entry("type-decimal128", "exact", [decimal128("v", dec("1.10"))]),
  entry("type-min-key", "exact", [minKey("v")]),
  entry("type-max-key", "exact", [maxKey("v")]),

  // ------------------------------------------------- binary subtypes
  ...[0, 1, 3, 4, 5, 6, 8, 0x80].map((subtype) =>
    entry(`binary-subtype-${subtype.toString(16).padStart(2, "0")}`, "exact", [
      binary("v", subtype, subtype === 3 || subtype === 4 || subtype === 5 ? filled(16, 0x11) : [0x00, 0x01, 0x02, 0x03]),
    ]),
  ),
  // Subtype 2 (the old binary) wraps its bytes in an int32 length of its own.
  entry("binary-subtype-02", "exact", [binary("v", 2, [0x04, 0x00, 0x00, 0x00, 0x0a, 0x0b, 0x0c, 0x0d])]),
  // Subtype 7 is a BSON column, which mongod validates (any other payload is
  // refused with code 378): one literal int32 with an empty name, then EOO.
  entry("binary-subtype-07", "exact", [binary("v", 7, [0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])]),
  entry("binary-empty", "exact", [binary("v", 0, [])]),

  // ------------------------------------------------- Decimal128 edges
  entry("decimal-zero-and-negative-zero", "exact", [decimal128("z", dec("0")), decimal128("n", dec("-0"))]),
  entry("decimal-exponent-edges", "exact", [decimal128("max", dec("1E+6144")), decimal128("min", dec("-1E-6176"))]),
  entry("decimal-max-significand", "exact", [decimal128("v", dec("9999999999999999999999999999999999E+6111"))]),
  entry("decimal-trailing-zeros", "exact", [decimal128("one", dec("1.0")), decimal128("two", dec("1.00"))]),
  entry("decimal-specials", "exact", [decimal128("nan", dec("NaN")), decimal128("inf", dec("Infinity")), decimal128("ninf", dec("-Infinity"))]),
  entry("decimal-noncanonical", "column-not-in-ddl", [decimal128("v", DECIMAL_NONCANONICAL)]),
  entry("decimal-nan-payload", "column-not-in-ddl", [decimal128("v", DECIMAL_NAN_PAYLOAD)]),

  // ------------------------------------------------ doubles and numbers
  entry("double-negative-zero", "exact", [double("v", -0)]),
  entry("double-nan", "exact", [doubleBits("v", 0x7ff8_0000_0000_0000n)]),
  entry("double-nan-payload", "column-not-in-ddl", [doubleBits("v", 0x7ff8_0000_0000_0001n)]),
  entry("double-nan-negative", "column-not-in-ddl", [doubleBits("v", 0xfff8_0000_0000_0000n)]),
  entry("double-nan-signalling", "column-not-in-ddl", [doubleBits("v", 0x7ff0_0000_0000_0001n)]),
  entry("double-infinities", "exact", [double("p", Number.POSITIVE_INFINITY), double("n", Number.NEGATIVE_INFINITY)]),
  entry("double-extremes", "exact", [double("tiny", 5e-324), double("max", Number.MAX_VALUE), double("big", 2 ** 53 + 2)]),
  entry("numbers-one-each-type", "exact", [int32("i", 1), int64("l", 1n), double("d", 1), decimal128("m", dec("1"))]),

  // --------------------------------------------- names, order and shape
  entry("order-as-stored", "exact", [str("b", "1"), str("a", "2"), str("c", "3")]),
  entry("order-integer-like-names", "column-not-in-ddl", [str("2", "x"), str("1", "y")]),
  entry("empty-document", "exact", []),
  entry("empty-values", "exact", [str("s", ""), sub("o"), arr("a")]),
  entry("empty-name", "exact", [str("", "x")]),
  entry("dotted-name", "column-not-in-ddl", [str("a.b", "x")]),
  entry("dollar-name", "column-not-in-ddl", [str("$dollar", "x")]),
  entry("dollar-name-nested", "column-not-in-ddl", [sub("o", str("$x", "y"))]),
  entry("dbref-shape", "column-not-in-ddl", [sub("ref", str("$ref", "coll"), objectId("$id", oid(3)))]),
  entry("nested-100-levels", "exact", [nested("deep", 100)]),

  // ---------------------------------------------------- _id types
  entry("id-int32", "exact", [], (name) => int32(name, 7)),
  entry("id-int64", "exact", [], (name) => int64(name, 8n)),
  entry("id-double", "exact", [], (name) => double(name, 9.5)),
  entry("id-decimal128", "exact", [], (name) => decimal128(name, dec("10.25"))),
  entry("id-object-id", "exact", [], (name) => objectId(name, oid(4))),
  entry("id-uuid", "exact", [], (name) => binary(name, 4, filled(16, 0x22))),
  entry("id-document", "exact", [], (name) => sub(name, str("k", "id-document"))),
  entry("id-min-key", "exact", [], (name) => minKey(name)),
  entry("id-max-key", "exact", [], (name) => maxKey(name)),

  // ------------------------------------------------------- near 16 MiB
  nearLimit("near-16-mib", NEAR_LIMIT),
];

// ---------------------------------------------------------- the siwenonces wrap

/** The siwenonces columns in emitted order, then `extras`: the typed path's document. */
export function typedDocument(entryAt: number, label: string, extras: readonly Uint8Array[]): { doc: Uint8Array; idHex: string } {
  const id = oid(0x80 + entryAt);
  return {
    doc: doc(
      objectId("_id", id),
      int32("__v", 0),
      str("address", "0xsynthetic"),
      date("createdAt", 1_759_000_000_123n),
      str("nonce", label),
      date("updatedAt", 1_759_000_000_124n),
      ...extras,
    ),
    idHex: Buffer.from(id).toString("hex"),
  };
}

// -------------------------------------------------------------- OP_MSG

const OP_MSG = 2013;

export interface RawTarget {
  readonly host: string;
  readonly port: number;
}

/** A refused write: the server's code and the index of the document, never its message. */
export class RawWriteError extends Error {
  readonly code: number | null;

  constructor(what: string, code: number | null) {
    super(`${what}${code === null ? "" : ` (code ${code})`}`);
    this.name = "RawWriteError";
    this.code = code;
  }
}

function int32Le(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return out;
}

/**
 * Sends one OP_MSG per command on a single loopback connection and reads
 * each reply. `sequence` is a kind-1 section: documents sent as written.
 */
export class RawClient {
  private readonly socket: Socket;
  private buffered = Buffer.alloc(0);
  private waiting: { resolve: (reply: Buffer) => void; reject: (error: Error) => void } | null = null;
  private failed = false;
  private requestId = 0;

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => {
      this.buffered = Buffer.concat([this.buffered, chunk]);
      this.drain();
    });
    // A lost connection fails the command in flight; the error is not
    // passed on, so no address or server text reaches a report.
    const fail = () => {
      this.failed = true;
      const pending = this.waiting;
      this.waiting = null;
      pending?.reject(new RawWriteError("the raw connection closed", null));
    };
    socket.on("error", fail);
    socket.on("close", fail);
  }

  static async open(target: RawTarget): Promise<RawClient> {
    if (!["127.0.0.1", "localhost", "::1"].includes(target.host)) throw new RawWriteError("the raw writer targets loopback only", null);
    const socket = connect({ host: target.host, port: target.port });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    return new RawClient(socket);
  }

  private drain(): void {
    if (this.waiting === null || this.buffered.length < 4) return;
    const length = this.buffered.readInt32LE(0);
    if (this.buffered.length < length) return;
    const reply = this.buffered.subarray(0, length);
    this.buffered = this.buffered.subarray(length);
    const pending = this.waiting;
    this.waiting = null;
    pending.resolve(reply);
  }

  async command(
    db: string,
    body: Record<string, unknown>,
    sequence?: { readonly name: string; readonly docs: readonly Uint8Array[] },
  ): Promise<Record<string, unknown>> {
    if (this.failed) throw new RawWriteError("the raw connection closed", null);
    const sections: Uint8Array[] = [new Uint8Array([0]), BSON.serialize({ ...body, $db: db })];
    if (sequence !== undefined) {
      const identifier = concat(ascii(sequence.name), [0]);
      const payload = concat(...sequence.docs);
      sections.push(new Uint8Array([1]), int32Le(4 + identifier.length + payload.length), identifier, payload);
    }
    const tail = concat(int32Le(0), ...sections);
    this.requestId += 1;
    const message = concat(int32Le(16 + tail.length), int32Le(this.requestId), int32Le(0), int32Le(OP_MSG), tail);
    const reply = new Promise<Buffer>((resolve, reject) => {
      this.waiting = { resolve, reject };
    });
    this.socket.write(message);
    const bytes = await reply;
    if (bytes.readInt32LE(12) !== OP_MSG || bytes[20] !== 0) throw new RawWriteError("the reply is not an OP_MSG body", null);
    // The body by its own length: a checksum or another section may follow.
    return BSON.deserialize(bytes.subarray(21, 21 + bytes.readInt32LE(21)), { promoteValues: true });
  }

  /** Inserts `docs` one command each, as written; throws on any refusal. */
  async insert(db: string, collection: string, docs: readonly Uint8Array[], labels: readonly string[]): Promise<void> {
    for (const [index, document] of docs.entries()) {
      const reply = await this.command(db, { insert: collection, ordered: true, writeConcern: { w: "majority" } }, { name: "documents", docs: [document] });
      checkWrite(reply, `insert ${labels[index]}`);
    }
  }

  /** `$set: { touched: true }` on each `_id` element, matched as written. */
  async touch(db: string, collection: string, ids: readonly Uint8Array[], labels: readonly string[]): Promise<void> {
    for (const [index, id] of ids.entries()) {
      const statement = doc(sub("q", id), sub("u", sub("$set", bool("touched", 1))));
      const reply = await this.command(db, { update: collection, ordered: true, writeConcern: { w: "majority" } }, { name: "updates", docs: [statement] });
      checkWrite(reply, `update ${labels[index]}`);
      if (reply.nModified !== 1) throw new RawWriteError(`update ${labels[index]} modified ${String(reply.nModified)} documents`, null);
    }
  }

  close(): void {
    this.failed = true;
    this.socket.destroy();
  }
}

function checkWrite(reply: Record<string, unknown>, what: string): void {
  const writeErrors = reply.writeErrors as { code?: number }[] | undefined;
  if (writeErrors !== undefined && writeErrors.length > 0) throw new RawWriteError(`${what} was refused`, writeErrors[0]!.code ?? null);
  if (reply.ok !== 1) throw new RawWriteError(`${what} failed`, typeof reply.code === "number" ? reply.code : null);
}
