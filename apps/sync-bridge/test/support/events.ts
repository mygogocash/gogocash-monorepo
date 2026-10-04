/**
 * Synthetic raw change events for the capture unit suites (#3020 S1).
 *
 * Events are serialized from Maps, so field order is exactly what each
 * builder lists, in the order the server writes them (probe 4 recorded the
 * fragment shapes). Every document value and every _id carries a sentinel, and
 * every lsid uses a recognisable byte pattern, so a suite can prove that a
 * CaptureError's message and stack hold none of them.
 */

import assert from "node:assert/strict";
import { inspect } from "node:util";

import { BSON, Binary, Long, Timestamp } from "mongodb";

import { CaptureError, type CaptureErrorCode } from "../../src/capture/grouper.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";

/** A document value that must never reach an error. */
export const SENTINEL_VALUE = "sentinel-value-3f9c2a";
/** The prefix of every synthetic _id; it must never reach an error either. */
export const SENTINEL_ID = "sentinel-id-77ab01";
/** The first bytes of every synthetic lsid UUID, so its hex is recognisable. */
const LSID_PREFIX = [0xde, 0xad, 0xbe, 0xef, 0x5e, 0x55, 0x10, 0x4d];

export type Fields = Array<[string, unknown]>;

/** BSON bytes of `fields`, in the order given. */
export function raw(fields: Fields): Uint8Array {
  return BSON.serialize(new Map(fields));
}

/** A copy of the raw `_id` document of a raw event. */
export function idOf(event: Uint8Array): Uint8Array {
  const parsed = BSON.deserialize(event, { raw: true }) as { _id: Uint8Array };
  return new Uint8Array(parsed._id);
}

let tokenSeq = 0;

/** A resume-token-shaped `_id` document, unique per call. */
export function token(): Map<string, unknown> {
  tokenSeq += 1;
  return new Map([["_data", `82${tokenSeq.toString(16).padStart(30, "0")}`]]);
}

/** The bytes of a fresh high-water-mark token: one the server has moved past. */
export function pastToken(): Uint8Array {
  return raw([...token()]);
}

/** A logical session id whose UUID starts with the sentinel byte pattern. */
export function lsid(n: number): Map<string, unknown> {
  const id = new Uint8Array(16);
  id.set(LSID_PREFIX);
  id[15] = n;
  return new Map<string, unknown>([
    ["id", new Binary(id, 4)],
    ["uid", new Binary(new Uint8Array(32), 0)],
  ]);
}

/** The lowercase hex of the sentinel lsid prefix, as an lsidKey would hold it. */
export const LSID_HEX = Buffer.from(LSID_PREFIX).toString("hex");

export function documentKey(id: string): Map<string, unknown> {
  return new Map([["_id", `${SENTINEL_ID}-${id}`]]);
}

/** A post-image of `id` whose value field carries the sentinel and `version`. */
export function doc(id: string, version = 0): Map<string, unknown> {
  return new Map<string, unknown>([
    ["_id", `${SENTINEL_ID}-${id}`],
    ["v", `${SENTINEL_VALUE}-${version}`],
  ]);
}

export interface EventSpec {
  readonly op?: string;
  /** clusterTime as [t, i]; null leaves the field out. */
  readonly ct?: readonly [number, number] | null;
  readonly db?: string;
  /** null gives a database-level ns ({db} only); undefined gives "c". */
  readonly coll?: string | null;
  /** Leave ns out entirely. */
  readonly noNs?: boolean;
  /** Session number; with `txn`, the event belongs to a transaction. */
  readonly lsid?: number;
  readonly txn?: number;
  /** Document id; null leaves documentKey out. */
  readonly id?: string | null;
  /** Post-image version; null writes fullDocument: null, "absent" leaves it out. */
  readonly full?: number | null | "absent";
  /** Write an updateDescription. */
  readonly updateDescription?: boolean;
  /** The updateDescription's updatedFields; one sentinel field when absent. */
  readonly updatedFields?: Fields;
  readonly extra?: Fields;
}

const CRUD = new Set(["insert", "update", "replace", "delete"]);

/** The fields of one change event, in server order, without `_id`. */
export function eventFields(spec: EventSpec = {}): Fields {
  const op = spec.op ?? "insert";
  const fields: Fields = [["operationType", op]];
  const ct = spec.ct === undefined ? [10, 1] : spec.ct;
  if (ct !== null) fields.push(["clusterTime", new Timestamp({ t: ct[0], i: ct[1] })]);
  fields.push(["wallTime", new Date(0)]);
  if (spec.lsid !== undefined) fields.push(["lsid", lsid(spec.lsid)]);
  if (spec.txn !== undefined) fields.push(["txnNumber", Long.fromNumber(spec.txn)]);
  if (!spec.noNs) {
    const coll = spec.coll === undefined ? "c" : spec.coll;
    const ns: Fields = [["db", spec.db ?? "d"]];
    if (coll !== null) ns.push(["coll", coll]);
    fields.push(["ns", new Map(ns)]);
  }
  const id = spec.id === undefined ? (CRUD.has(op) ? "1" : null) : spec.id;
  if (id !== null) fields.push(["documentKey", documentKey(id)]);
  if (spec.updateDescription ?? op === "update") {
    fields.push([
      "updateDescription",
      new Map<string, unknown>([
        ["updatedFields", new Map(spec.updatedFields ?? [["v", SENTINEL_VALUE]])],
        ["removedFields", []],
        ["truncatedArrays", []],
      ]),
    ]);
  }
  const full = spec.full === undefined ? (op === "delete" ? "absent" : 0) : spec.full;
  if (full === null) fields.push(["fullDocument", null]);
  else if (full !== "absent" && id !== null) fields.push(["fullDocument", doc(id, full)]);
  fields.push(...(spec.extra ?? []));
  return fields;
}

/** One raw change event. */
export function event(spec: EventSpec = {}): Uint8Array {
  return raw([["_id", token()], ...eventFields(spec)]);
}

/** A transaction event: session `session`, txnNumber `txn`. */
export function txnEvent(session: number, txn: number, spec: EventSpec = {}): Uint8Array {
  return event({ ...spec, lsid: session, txn });
}

/**
 * The raw fragments of one event split `of` ways. Fragment 1 carries every
 * field but the post-image (probe 4: ns, operationType, documentKey,
 * clusterTime, updateDescription); the last fragment carries fullDocument.
 * With three or more, updateDescription moves to fragment 2 and the middle
 * fragments carry nothing else, so top-level fields stay disjoint.
 */
export function splitFragments(spec: EventSpec, of: number): Uint8Array[] {
  const fields = eventFields({ updateDescription: true, ...spec });
  const full = fields.filter(([name]) => name === "fullDocument");
  const update = fields.filter(([name]) => name === "updateDescription");
  const first = fields.filter(([name]) => name !== "fullDocument" && (of < 3 || name !== "updateDescription"));
  const fragments: Uint8Array[] = [];
  for (let n = 1; n <= of; n += 1) {
    const split: [string, unknown] = [
      "splitEvent",
      new Map([
        ["fragment", n],
        ["of", of],
      ]),
    ];
    const body: Fields = n === 1 ? first : n === of ? full : n === 2 ? update : [];
    fragments.push(raw([["_id", token()], ...(n === 1 ? body : []), split, ...(n === 1 ? [] : body)]));
  }
  return fragments;
}

/** A raw fragment with explicit fields, for the malformed-split cases. */
export function fragment(n: number, of: number, fields: Fields = []): Uint8Array {
  return raw([
    ["_id", token()],
    ...fields,
    [
      "splitEvent",
      new Map([
        ["fragment", n],
        ["of", of],
      ]),
    ],
  ]);
}

/**
 * A batch of raw events. `pbrt` "last" sets the postBatchResumeToken to the
 * last event's `_id` (the server stopped on it), "past" to a token the server
 * has moved past, and a Uint8Array to those exact bytes.
 */
export function batch(events: readonly Uint8Array[], pbrt: "last" | "past" | Uint8Array | null = "last"): StreamBatch {
  let postBatchResumeToken: Uint8Array | null;
  if (pbrt === "last") {
    const last = events.at(-1);
    assert.ok(last, 'pbrt "last" needs an event');
    postBatchResumeToken = idOf(last);
  } else if (pbrt === "past") {
    postBatchResumeToken = pastToken();
  } else {
    postBatchResumeToken = pbrt;
  }
  return { events, postBatchResumeToken };
}

/** A copy of the raw updateDescription document of a raw event. */
export function updateDescriptionOf(event: Uint8Array): Uint8Array {
  const parsed = BSON.deserialize(event, { raw: true }) as { updateDescription?: Uint8Array };
  assert.ok(parsed.updateDescription, "the event has an updateDescription");
  return new Uint8Array(parsed.updateDescription);
}

/** The raw post-image bytes `doc(id, version)` serializes to. */
export function docBytes(id: string, version = 0): Uint8Array {
  return BSON.serialize(doc(id, version));
}

/** The raw documentKey bytes of `id`. */
export function keyBytes(id: string): Uint8Array {
  return BSON.serialize(documentKey(id));
}

/** Fails if the error's message, stack or inspected form holds a sentinel. */
export function assertValueFree(error: unknown): void {
  assert.ok(error instanceof Error);
  const surfaces = [error.message, error.stack ?? "", inspect(error), JSON.stringify(error)];
  const sentinels = [
    SENTINEL_VALUE,
    SENTINEL_ID,
    LSID_HEX,
    Buffer.from(SENTINEL_VALUE).toString("hex"),
    Buffer.from(SENTINEL_ID).toString("hex"),
  ];
  for (const surface of surfaces) {
    for (const sentinel of sentinels) {
      assert.ok(!surface.includes(sentinel), "an error surface holds a sentinel value or id");
    }
  }
}

function checkCaptureError(error: unknown, code: CaptureErrorCode): CaptureError {
  assert.ok(error instanceof CaptureError, `expected a CaptureError, got ${String(error)}`);
  assert.equal(error.code, code);
  assert.equal(error.message, code);
  assert.equal(error.name, "CaptureError");
  assertValueFree(error);
  return error;
}

/** Runs `fn`, which must throw a value-free CaptureError with `code`. */
export function assertCaptureError(fn: () => unknown, code: CaptureErrorCode): CaptureError {
  try {
    fn();
  } catch (error) {
    return checkCaptureError(error, code);
  }
  assert.fail(`expected CaptureError ${code}, nothing was thrown`);
}

/** The async form of assertCaptureError. */
export async function assertRejectsCapture(fn: () => Promise<unknown>, code: CaptureErrorCode): Promise<CaptureError> {
  try {
    await fn();
  } catch (error) {
    return checkCaptureError(error, code);
  }
  assert.fail(`expected CaptureError ${code}, nothing was thrown`);
}

/** Byte equality, with a value-free failure message. */
export function assertBytes(actual: Uint8Array | null | undefined, expected: Uint8Array, label: string): void {
  assert.ok(actual, `${label}: missing`);
  assert.ok(Buffer.from(actual).equals(Buffer.from(expected)), `${label}: bytes differ`);
}
