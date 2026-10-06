// Archive-side G0-a fingerprint of gogocash.usermycashbacks (#3038).
// Walks raw BSON only: count, ObjectId / BSON-date clocks, and an
// order-independent MD5 of the namespace's document bytes. Never decodes a
// string value. This MD5 is not mongod `dbHash`; the restore drill still uses
// the server command on a founder dispatch.

import { createHash } from "node:crypto";

import { BSON_TYPE, walkDocument, type BsonElement } from "../bson-walk.ts";
import { readArchive } from "./read-archive.ts";
import { archiveSource } from "./source.ts";

export const G0A_NS = Object.freeze({
  db: "gogocash",
  collection: "usermycashbacks",
});

export const G0A_FIELDS = [
  "v",
  "ns",
  "count",
  "max_id_time",
  "max_createdAt",
  "max_updatedAt",
  "dbHash",
] as const;

export type G0aFingerprint = {
  readonly v: 1;
  readonly ns: "gogocash.usermycashbacks";
  readonly count: number;
  readonly max_id_time: string | null;
  readonly max_createdAt: string | null;
  readonly max_updatedAt: string | null;
  readonly dbHash: string;
};

export type G0aCompare = {
  readonly verdict: "frozen" | "differs";
  readonly fields: readonly (typeof G0A_FIELDS)[number][];
};

const ISO =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/;
const HASH = /^[0-9a-f]{32}$/;

function nameEquals(
  bytes: Uint8Array,
  el: BsonElement,
  name: string,
): boolean {
  if (el.nameEnd - el.nameStart !== name.length) return false;
  for (let i = 0; i < name.length; i += 1) {
    if (bytes[el.nameStart + i] !== name.charCodeAt(i)) return false;
  }
  return true;
}

function readInt64(bytes: Uint8Array, offset: number): bigint {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
  return view.getBigInt64(0, true);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

function isoFromUnixSeconds(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function isoFromMillis(millis: bigint): string | null {
  const n = Number(millis);
  if (!Number.isFinite(n)) return null;
  const iso = new Date(n).toISOString();
  return ISO.test(iso) ? iso : null;
}

function objectIdSeconds(bytes: Uint8Array, start: number): number {
  return (
    ((bytes[start]! << 24) |
      (bytes[start + 1]! << 16) |
      (bytes[start + 2]! << 8) |
      bytes[start + 3]!) >>> 0
  );
}

type Observed = {
  readonly bytes: Uint8Array;
  readonly idKey: Uint8Array;
  readonly oid: Uint8Array | null;
  readonly created: bigint | null;
  readonly updated: bigint | null;
};

function observeDocument(bytes: Uint8Array): Observed {
  let idKey = new Uint8Array();
  let oid: Uint8Array | null = null;
  let created: bigint | null = null;
  let updated: bigint | null = null;
  for (const el of walkDocument(bytes)) {
    if (nameEquals(bytes, el, "_id")) {
      // Copy onto ArrayBuffer: subarray() is ArrayBufferLike (TS 5.7+).
      idKey = new Uint8Array(bytes.subarray(el.valueStart, el.valueEnd));
      if (el.type === BSON_TYPE.objectId) {
        oid = new Uint8Array(bytes.subarray(el.valueStart, el.valueEnd));
      }
    } else if (el.type === BSON_TYPE.date && nameEquals(bytes, el, "createdAt")) {
      created = readInt64(bytes, el.valueStart);
    } else if (el.type === BSON_TYPE.date && nameEquals(bytes, el, "updatedAt")) {
      updated = readInt64(bytes, el.valueStart);
    }
  }
  return { bytes, idKey, oid, created, updated };
}

export async function fingerprintG0a(
  input: AsyncIterable<Uint8Array>,
): Promise<G0aFingerprint> {
  const docs: Observed[] = [];
  for await (const event of readArchive(archiveSource(input))) {
    if (
      event.kind === "document" &&
      event.db === G0A_NS.db &&
      event.collection === G0A_NS.collection
    ) {
      docs.push(observeDocument(event.bytes));
    }
  }

  let maxOid: Uint8Array | null = null;
  let maxCreated: bigint | null = null;
  let maxUpdated: bigint | null = null;
  for (const doc of docs) {
    if (doc.oid !== null && (maxOid === null || compareBytes(doc.oid, maxOid) > 0)) {
      maxOid = doc.oid;
    }
    if (doc.created !== null && (maxCreated === null || doc.created > maxCreated)) {
      maxCreated = doc.created;
    }
    if (doc.updated !== null && (maxUpdated === null || doc.updated > maxUpdated)) {
      maxUpdated = doc.updated;
    }
  }

  const ordered = [...docs].sort((a, b) => compareBytes(a.idKey, b.idKey));
  const hash = createHash("md5");
  for (const doc of ordered) hash.update(doc.bytes);

  return {
    v: 1,
    ns: "gogocash.usermycashbacks",
    count: docs.length,
    max_id_time:
      maxOid === null ? null : isoFromUnixSeconds(objectIdSeconds(maxOid, 0)),
    max_createdAt: maxCreated === null ? null : isoFromMillis(maxCreated),
    max_updatedAt: maxUpdated === null ? null : isoFromMillis(maxUpdated),
    dbHash: hash.digest("hex"),
  };
}

function quoted(value: string): string {
  return `"${value}"`;
}

function clockToken(value: string | null): string {
  return value === null ? "null" : quoted(value);
}

export function formatG0aLine(fp: G0aFingerprint): string {
  // Exact G0-a key order. Clocks and dbHash are ISO / hex; ns is frozen.
  return `{"v":${fp.v},"ns":${quoted(fp.ns)},"count":${fp.count},"max_id_time":${clockToken(fp.max_id_time)},"max_createdAt":${clockToken(fp.max_createdAt)},"max_updatedAt":${clockToken(fp.max_updatedAt)},"dbHash":${quoted(fp.dbHash)}}`;
}

function clock(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string" && ISO.test(value)) return value;
  return undefined;
}

export function parseG0aFingerprint(value: unknown): G0aFingerprint | null {
  if (value === null || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  if (rec.v !== 1 || rec.ns !== "gogocash.usermycashbacks") return null;
  if (
    typeof rec.count !== "number" ||
    !Number.isSafeInteger(rec.count) ||
    rec.count < 0
  ) {
    return null;
  }
  const max_id_time = clock(rec.max_id_time);
  const max_createdAt = clock(rec.max_createdAt);
  const max_updatedAt = clock(rec.max_updatedAt);
  if (
    max_id_time === undefined ||
    max_createdAt === undefined ||
    max_updatedAt === undefined
  ) {
    return null;
  }
  if (typeof rec.dbHash !== "string" || !HASH.test(rec.dbHash)) return null;
  return {
    v: 1,
    ns: "gogocash.usermycashbacks",
    count: rec.count,
    max_id_time,
    max_createdAt,
    max_updatedAt,
    dbHash: rec.dbHash,
  };
}

export function compareG0aFingerprints(fps: readonly object[]): G0aCompare {
  const parsed = fps.map(parseG0aFingerprint);
  if (parsed.some((fp) => fp === null) || parsed.length < 2) {
    return { verdict: "differs", fields: [...G0A_FIELDS] };
  }
  const first = parsed[0]!;
  const fields: (typeof G0A_FIELDS)[number][] = [];
  for (const key of G0A_FIELDS) {
    if (parsed.some((fp) => fp![key] !== first[key])) fields.push(key);
  }
  return fields.length === 0
    ? { verdict: "frozen", fields: [] }
    : { verdict: "differs", fields };
}
