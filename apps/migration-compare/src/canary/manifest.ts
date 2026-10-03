// K4 (#3017): the canary manifest. Each night, planted canaries in a
// `<db>.sync_canary` collection produce known diffs; the manifest lists them
// so the verdict (./verdict.ts) can demand that the diff set equals it
// exactly. A missed canary proves the compare blind; an unplanned diff is a
// real failure.
//
// The manifest is JSON, signed with a detached Ed25519 signature over its
// exact bytes. The signature is verified BEFORE the bytes are parsed. Who
// holds the private key and signs nightly is an open question (README).
//
// Wire format (gogocash-compare-canary/v1), exact key sets:
//   { format, night: YYYY-MM-DD, archive_key, created_at: ISO UTC,
//     entries: [{ ns, id, target, path, kind }] }
// - archive_key is a nightly archive key (scripts/migration/lib/archive-age.mjs)
//   whose stamp date is `night`;
// - created_at is strictly before the run started, so canaries are planned
//   before the compare sees any diff;
// - ns is `<db>.sync_canary`, where <db> is the database the night compares
//   (never admin, config or local);
// - id is `objectId:<24 lowercase hex>` or `string:<lowercase hex of the
//   UTF-8 bytes, 1 to 128 bytes>`;
// - target is 'raw': `<db>.sync_canary` has no code contract, so it is
//   compared raw-only, and the CLI runs no typed check (a 'typed' canary
//   could never be found; the field stays in the format for when one runs);
// - kind is one the compare can produce for a raw-only namespace (see
//   PLANNABLE), and path is '' exactly for missing-in-target,
//   extra-in-target and malformed.
// Errors carry a code only: never a key, id, path or byte of the manifest.

import { createPublicKey, verify, type KeyObject } from "node:crypto";

import type { CompareDiffKind } from "../compare/run-compare.ts";

export const CANARY_COLLECTION = "sync_canary";
export const MANIFEST_FORMAT = "gogocash-compare-canary/v1";

const MAX_ENTRIES = 1000;
const MAX_PATH = 512;
const SIGNATURE_BYTES = 64;
/** scripts/migration/lib/archive-age.mjs ARCHIVE_KEY. */
const ARCHIVE_KEY =
  /^mongo\/[a-z0-9]+(?:-[a-z0-9]+)*-(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z\.archive\.gz$/;
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
const CREATED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
/** Base64 of exactly 64 bytes, then an optional single newline. */
const SIGNATURE_FILE = /^([A-Za-z0-9+/]{86}==)\n?$/;
const OBJECT_ID = /^objectId:([0-9a-f]{24})$/;
const STRING_ID = /^string:((?:[0-9a-f]{2}){1,128})$/;
/** Printable ASCII, no space: relation v1 paths and their masks. */
const PATH = /^[\x21-\x7e]+$/;
/** A MongoDB database name: no '.', space, '$', '/', '\\', '"' or NUL. */
const DB_NAME = /^[^./\\ "$\x00]{1,63}$/;
const SYSTEM_DATABASES: ReadonlySet<string> = new Set([
  "admin",
  "config",
  "local",
]);

/**
 * Whether a canary may plan each CompareDiffKind: only kinds the compare can
 * produce for a raw-only namespace, because a canary planning any other is
 * always missed and voids every night. 'unresolved' is never in the exact
 * window; 'numeric-value' needs a normalized path, which the compare never
 * passes to relation v1; 'transform-error' is reported on the typed target
 * only. A malformed raw.docs row is a whole-document 'malformed' diff
 * carrying the truth's id. The Record type makes the typecheck fail when the
 * compare adds, renames or removes a kind and this list is not updated.
 */
const PLANNABLE: Readonly<Record<CompareDiffKind, boolean>> = {
  missing: true,
  type: true,
  value: true,
  "binary-subtype": true,
  "regex-flags": true,
  "numeric-value": false,
  "negative-zero": true,
  "key-order": true,
  "array-length": true,
  "array-index": true,
  malformed: true,
  "missing-in-target": true,
  "extra-in-target": true,
  "transform-error": false,
  unresolved: false,
};
const PLANNABLE_KINDS: ReadonlySet<string> = new Set(
  Object.entries(PLANNABLE)
    .filter(([, plannable]) => plannable)
    .map(([kind]) => kind),
);
const WHOLE_DOCUMENT_KINDS: ReadonlySet<string> = new Set([
  "missing-in-target",
  "extra-in-target",
  "malformed",
]);

const MANIFEST_KEYS = ["archive_key", "created_at", "entries", "format", "night"];
const ENTRY_KEYS = ["id", "kind", "ns", "path", "target"];

export interface CanaryEntry {
  readonly ns: string;
  readonly id: string;
  readonly target: "raw" | "typed";
  readonly path: string;
  readonly kind: string;
}

export interface CanaryManifest {
  readonly format: typeof MANIFEST_FORMAT;
  readonly night: string;
  readonly archiveKey: string;
  readonly createdAt: string;
  readonly entries: readonly CanaryEntry[];
}

export interface ManifestVerifier {
  verify(bytes: Uint8Array, signature: Uint8Array): boolean;
}

export type ManifestErrorCode =
  | "signature-invalid"
  | "malformed"
  | "format"
  | "night-mismatch"
  | "archive-key-mismatch"
  | "written-after-start"
  | "empty"
  | "entry-outside-canary"
  | "entry-invalid"
  | "entry-duplicate";

/** A manifest the night cannot use. The message is the code alone. */
export class ManifestError extends Error {
  readonly code: ManifestErrorCode;

  constructor(code: ManifestErrorCode) {
    super(code);
    this.name = "ManifestError";
    this.code = code;
  }
}

/**
 * A verifier for detached Ed25519 signatures under `publicKeyPem` (SPKI
 * PEM). Throws a TypeError, naming no key material, for anything that is not
 * an Ed25519 public key.
 */
export function ed25519Verifier(publicKeyPem: string): ManifestVerifier {
  let key: KeyObject;
  try {
    key = createPublicKey(publicKeyPem);
  } catch {
    throw new TypeError("the canary public key is not a PEM public key");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new TypeError("the canary public key is not an Ed25519 key");
  }
  return {
    verify(bytes: Uint8Array, signature: Uint8Array): boolean {
      if (signature.length !== SIGNATURE_BYTES) return false;
      try {
        return verify(null, bytes, key, signature);
      } catch {
        return false;
      }
    },
  };
}

/**
 * The stamp date (YYYY-MM-DD) of a nightly archive key, or null for anything
 * that is not one. The CLI derives the night it expects from --archive-key
 * with this, so the CLI and the manifest read a key the same way.
 */
export function nightOfArchiveKey(key: unknown): string | null {
  const stamp = typeof key === "string" ? ARCHIVE_KEY.exec(key) : null;
  return stamp === null ? null : `${stamp[1]}-${stamp[2]}-${stamp[3]}`;
}

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true });

function decodeSignature(file: Uint8Array): Uint8Array {
  let text: string;
  try {
    text = fatalUtf8.decode(file);
  } catch {
    throw new ManifestError("signature-invalid");
  }
  const match = SIGNATURE_FILE.exec(text);
  if (match === null) throw new ManifestError("signature-invalid");
  const signature = new Uint8Array(Buffer.from(match[1]!, "base64"));
  if (signature.length !== SIGNATURE_BYTES) {
    throw new ManifestError("signature-invalid");
  }
  return signature;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]) => {
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((key, n) => key === keys[n]);
};

/** A real calendar date in `YYYY-MM-DD`. */
function isCalendarDate(text: string): boolean {
  if (!NIGHT.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

/** created_at in milliseconds, or null unless strict ISO UTC and a real time. */
function createdAtMs(text: unknown): number | null {
  if (typeof text !== "string" || !CREATED_AT.test(text)) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString();
  const canonical = text.includes(".") ? iso : iso.replace(".000Z", "Z");
  return canonical === text ? ms : null;
}

/** The {_id} key document bytes of a canonical id, or null when invalid. */
function keyOf(id: string): Uint8Array | null {
  const oid = OBJECT_ID.exec(id);
  if (oid !== null) {
    return keyDocument(0x07, Buffer.from(oid[1]!, "hex"));
  }
  const str = STRING_ID.exec(id);
  if (str === null) return null;
  const utf8 = Buffer.from(str[1]!, "hex");
  try {
    fatalUtf8.decode(utf8);
  } catch {
    return null;
  }
  // A BSON string: int32 length (bytes plus the NUL), the bytes, then NUL.
  const value = new Uint8Array(4 + utf8.length + 1);
  new DataView(value.buffer).setInt32(0, utf8.length + 1, true);
  value.set(utf8, 4);
  return keyDocument(0x02, value);
}

/** The BSON document {_id: <value>} for a value of `type`. */
function keyDocument(type: number, value: Uint8Array): Uint8Array {
  const size = 4 + 1 + 4 + value.length + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  out[4] = type;
  out.set([0x5f, 0x69, 0x64, 0x00], 5); // "_id\0"
  out.set(value, 9);
  out[size - 1] = 0x00;
  return out;
}

/**
 * The {_id} key document of a canonical canary id: the bytes the compare
 * keys documents by (compare/key.ts), so the run's idOfKey maps a manifest id
 * to the same HMAC id a diff carries.
 */
export function canaryKey(id: string): Uint8Array {
  const key = keyOf(id);
  if (key === null) throw new ManifestError("entry-invalid");
  return key;
}

function checkEntry(value: unknown, database: string): CanaryEntry {
  if (!isRecord(value) || !hasExactKeys(value, ENTRY_KEYS)) {
    throw new ManifestError("entry-invalid");
  }
  const { ns, id, target, path, kind } = value;
  if (
    typeof ns !== "string" ||
    typeof id !== "string" ||
    typeof path !== "string" ||
    typeof kind !== "string" ||
    target !== "raw"
  ) {
    throw new ManifestError("entry-invalid");
  }
  const dot = ns.indexOf(".");
  const db = dot < 0 ? ns : ns.slice(0, dot);
  if (dot < 0 || !DB_NAME.test(db)) throw new ManifestError("entry-invalid");
  if (
    ns.slice(dot + 1) !== CANARY_COLLECTION ||
    SYSTEM_DATABASES.has(db) ||
    db !== database
  ) {
    throw new ManifestError("entry-outside-canary");
  }
  if (keyOf(id) === null || !PLANNABLE_KINDS.has(kind)) {
    throw new ManifestError("entry-invalid");
  }
  const wholeDocument = WHOLE_DOCUMENT_KINDS.has(kind);
  const pathOk = wholeDocument
    ? path === ""
    : path.length <= MAX_PATH && PATH.test(path);
  if (!pathOk) throw new ManifestError("entry-invalid");
  return { ns, id, target, path, kind };
}

/**
 * The verified manifest for this night. The signature is checked first,
 * over the exact bytes; then the shape, the night, the archive key and the
 * creation time; then every entry.
 */
export function loadCanaryManifest(
  bytes: Uint8Array,
  signature: Uint8Array,
  verifier: ManifestVerifier,
  expect: {
    readonly night: string;
    readonly archiveKey: string;
    readonly runStartedAtMs: number;
    /** The database the night compares; every canary must live in it. */
    readonly database: string;
  },
): CanaryManifest {
  if (!verifier.verify(bytes, decodeSignature(signature))) {
    throw new ManifestError("signature-invalid");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fatalUtf8.decode(bytes));
  } catch {
    throw new ManifestError("malformed");
  }
  if (!isRecord(parsed) || !hasExactKeys(parsed, MANIFEST_KEYS)) {
    throw new ManifestError("malformed");
  }
  const { format, night, archive_key: archiveKey, created_at: createdAt, entries } = parsed;
  if (format !== MANIFEST_FORMAT) throw new ManifestError("format");
  if (typeof night !== "string" || !isCalendarDate(night)) {
    throw new ManifestError("malformed");
  }
  const keyNight = nightOfArchiveKey(archiveKey);
  if (keyNight === null) throw new ManifestError("malformed");
  if (archiveKey !== expect.archiveKey) {
    throw new ManifestError("archive-key-mismatch");
  }
  if (night !== keyNight || night !== expect.night) {
    throw new ManifestError("night-mismatch");
  }
  const created = createdAtMs(createdAt);
  if (created === null) throw new ManifestError("malformed");
  if (created >= expect.runStartedAtMs) {
    throw new ManifestError("written-after-start");
  }
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) {
    throw new ManifestError("malformed");
  }
  if (entries.length === 0) throw new ManifestError("empty");
  const seen = new Set<string>();
  const checked = entries.map((value: unknown) => {
    const entry = checkEntry(value, expect.database);
    const tuple = [entry.target, entry.ns, entry.id, entry.path, entry.kind].join("\u0000");
    if (seen.has(tuple)) throw new ManifestError("entry-duplicate");
    seen.add(tuple);
    return entry;
  });
  return {
    format: MANIFEST_FORMAT,
    night,
    archiveKey: expect.archiveKey,
    createdAt: createdAt as string,
    entries: checked,
  };
}
