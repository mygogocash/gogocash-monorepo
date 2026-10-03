import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";

import { BSON, ObjectId } from "bson";

import {
  CANARY_COLLECTION,
  MANIFEST_FORMAT,
  ManifestError,
  canaryKey,
  ed25519Verifier,
  loadCanaryManifest,
  type ManifestErrorCode,
  type ManifestVerifier,
} from "../src/canary/manifest.ts";

// A key pair made for this test run only; nothing here is a real key.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const verifier = ed25519Verifier(PEM);

const ARCHIVE_KEY = "mongo/gogocash-production-2026-10-02T190000Z.archive.gz";
const NIGHT = "2026-10-02";
const STARTED_MS = Date.UTC(2026, 9, 2, 20, 0, 0);
const EXPECT = { night: NIGHT, archiveKey: ARCHIVE_KEY, runStartedAtMs: STARTED_MS, database: "gogocash" };
const OID = "6540000000000000000000aa";

type Wire = Record<string, unknown>;
const wireEntry = (over: Wire = {}): Wire => ({
  ns: "gogocash.sync_canary",
  id: `objectId:${OID}`,
  target: "raw",
  path: "v",
  kind: "value",
  ...over,
});
const wire = (over: Wire = {}): Wire => ({
  format: MANIFEST_FORMAT,
  night: NIGHT,
  archive_key: ARCHIVE_KEY,
  created_at: "2026-10-02T18:30:00.000Z",
  entries: [
    wireEntry(),
    wireEntry({ id: "string:63616e617279", path: "", kind: "missing-in-target" }),
  ],
  ...over,
});

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const signatureFile = (bytes: Uint8Array, newline = "\n") =>
  new TextEncoder().encode(sign(null, bytes, privateKey).toString("base64") + newline);
const load = (value: unknown, expect = EXPECT) => {
  const bytes = encode(value);
  return loadCanaryManifest(bytes, signatureFile(bytes), verifier, expect);
};

function codeOf(fn: () => unknown): ManifestErrorCode {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ManifestError, "a ManifestError");
    assert.equal(error.message, error.code, "the message is the code alone");
    assert.equal(error.name, "ManifestError");
    return error.code;
  }
  assert.fail("expected a ManifestError");
}

test("a valid, signed manifest loads", () => {
  const manifest = load(wire());
  assert.deepEqual(manifest, {
    format: MANIFEST_FORMAT,
    night: NIGHT,
    archiveKey: ARCHIVE_KEY,
    createdAt: "2026-10-02T18:30:00.000Z",
    entries: [
      { ns: "gogocash.sync_canary", id: `objectId:${OID}`, target: "raw", path: "v", kind: "value" },
      { ns: "gogocash.sync_canary", id: "string:63616e617279", target: "raw", path: "", kind: "missing-in-target" },
    ],
  });
  assert.equal(MANIFEST_FORMAT, "gogocash-compare-canary/v1");
  assert.equal(CANARY_COLLECTION, "sync_canary");
});

test("the signature file may end without a newline", () => {
  const bytes = encode(wire());
  assert.equal(loadCanaryManifest(bytes, signatureFile(bytes, ""), verifier, EXPECT).night, NIGHT);
});

test("one flipped byte is signature-invalid, checked before any parse", () => {
  const bytes = encode(wire());
  const signature = signatureFile(bytes);
  const flipped = Uint8Array.from(bytes);
  flipped[10] ^= 0x01;
  assert.equal(codeOf(() => loadCanaryManifest(flipped, signature, verifier, EXPECT)), "signature-invalid");

  // Bytes that are not JSON at all still fail on the signature, not the parse.
  const garbage = new TextEncoder().encode("{not json");
  assert.equal(codeOf(() => loadCanaryManifest(garbage, signature, verifier, EXPECT)), "signature-invalid");

  // The verifier sees the exact manifest bytes and the decoded 64-byte signature.
  const calls: { bytes: Uint8Array; signature: Uint8Array }[] = [];
  const spy: ManifestVerifier = {
    verify(b, s) {
      calls.push({ bytes: b, signature: s });
      return false;
    },
  };
  assert.equal(codeOf(() => loadCanaryManifest(garbage, signature, spy, EXPECT)), "signature-invalid");
  assert.equal(calls.length, 1);
  assert.deepEqual([...calls[0]!.bytes], [...garbage]);
  assert.equal(calls[0]!.signature.length, 64);
});

test("a signature file that is not base64 of 64 bytes is signature-invalid", () => {
  const bytes = encode(wire());
  const good = new TextDecoder().decode(signatureFile(bytes, ""));
  for (const text of ["", "not base64!", good.slice(4), `${good}AAAA`, ` ${good}`, `${good}\n\n`, `${good}\r\n`]) {
    const file = new TextEncoder().encode(text);
    assert.equal(codeOf(() => loadCanaryManifest(bytes, file, verifier, EXPECT)), "signature-invalid", JSON.stringify(text.length));
  }
});

test("ed25519Verifier refuses a key that is not Ed25519", () => {
  const { publicKey: rsa } = generateKeyPairSync("rsa", { modulusLength: 1024 });
  assert.throws(() => ed25519Verifier(rsa.export({ type: "spki", format: "pem" }).toString()), TypeError);
  assert.throws(() => ed25519Verifier("not a key"), TypeError);
});

test("an entry outside a <db>.sync_canary namespace is entry-outside-canary", () => {
  for (const ns of ["app.users", "sync_canary.users", "admin.sync_canary", "config.sync_canary", "local.sync_canary", "app.sync_canary.x", "app.sync_canary_2"]) {
    assert.equal(codeOf(() => load(wire({ entries: [wireEntry({ ns })] }))), "entry-outside-canary", ns);
  }
  for (const ns of ["sync_canary", ".sync_canary", "a b.sync_canary", "a$b.sync_canary"]) {
    assert.equal(codeOf(() => load(wire({ entries: [wireEntry({ ns })] }))), "entry-invalid", ns);
  }
});

test("an entry in a database other than the compared one is entry-outside-canary", () => {
  // The compare reads one database, so a canary anywhere else is never found.
  assert.equal(codeOf(() => load(wire({ entries: [wireEntry({ ns: "app.sync_canary" })] }))), "entry-outside-canary");
  assert.equal(load(wire({ entries: [wireEntry({ ns: "app.sync_canary" })] }), { ...EXPECT, database: "app" }).entries.length, 1);
});

test("created_at equal to or after the run start is written-after-start", () => {
  for (const createdAt of ["2026-10-02T20:00:00.000Z", "2026-10-02T20:00:00Z", "2026-10-02T21:00:00.000Z"]) {
    assert.equal(codeOf(() => load(wire({ created_at: createdAt }))), "written-after-start", createdAt);
  }
  assert.equal(load(wire({ created_at: "2026-10-02T19:59:59.999Z" })).createdAt, "2026-10-02T19:59:59.999Z");
  for (const createdAt of ["2026-10-02 18:30:00Z", "2026-10-02T18:30:00+07:00", "2026-02-30T00:00:00Z", "yesterday", 1]) {
    assert.equal(codeOf(() => load(wire({ created_at: createdAt }))), "malformed", String(createdAt));
  }
});

test("a night or archive key that does not match is refused", () => {
  assert.equal(codeOf(() => load(wire(), { ...EXPECT, night: "2026-10-03" })), "night-mismatch");
  assert.equal(codeOf(() => load(wire({ night: "2026-10-01" }), { ...EXPECT, night: "2026-10-01" })), "night-mismatch");
  assert.equal(
    codeOf(() => load(wire(), { ...EXPECT, archiveKey: "mongo/gogocash-production-2026-10-02T190001Z.archive.gz" })),
    "archive-key-mismatch",
  );
  for (const key of ["mongo/../x-2026-10-02T190000Z.archive.gz", "mongo/x-2026-10-02T190000Z.archive", "s3://bucket/mongo/x-2026-10-02T190000Z.archive.gz"]) {
    assert.equal(codeOf(() => load(wire({ archive_key: key }))), "malformed", key);
  }
  for (const night of ["2026-10-2", "2026-13-02", "20261002"]) {
    assert.equal(codeOf(() => load(wire({ night }))), "malformed", night);
  }
});

test("unknown keys, a bad id, kind or path, a duplicate, an empty or oversized list are refused", () => {
  assert.equal(codeOf(() => load(wire({ extra: 1 }))), "malformed");
  const { entries: _dropped, ...noEntries } = wire();
  assert.equal(codeOf(() => load(noEntries)), "malformed");
  assert.equal(codeOf(() => load([wire()])), "malformed");
  assert.equal(codeOf(() => load(wire({ format: "gogocash-compare-canary/v2" }))), "format");
  assert.equal(codeOf(() => load(wire({ entries: [] }))), "empty");
  assert.equal(codeOf(() => load(wire({ entries: "x" }))), "malformed");
  const many = Array.from({ length: 1001 }, (_, n) =>
    wireEntry({ id: `string:${Buffer.from(`canary-${n}`).toString("hex")}` }),
  );
  assert.equal(codeOf(() => load(wire({ entries: many }))), "malformed");
  assert.equal(load(wire({ entries: many.slice(0, 1000) })).entries.length, 1000);

  const invalid: Wire[] = [
    wireEntry({ note: "x" }),
    { ns: "gogocash.sync_canary", id: `objectId:${OID}`, target: "raw", path: "v" },
    wireEntry({ id: `objectId:${OID.toUpperCase()}` }),
    wireEntry({ id: `objectId:${OID.slice(1)}` }),
    wireEntry({ id: OID }),
    wireEntry({ id: "string:abc" }),
    wireEntry({ id: "string:" }),
    wireEntry({ id: `string:${"61".repeat(129)}` }),
    wireEntry({ id: "string:ff" }),
    wireEntry({ id: 7 }),
    wireEntry({ target: "both" }),
    wireEntry({ kind: "bogus" }),
    wireEntry({ kind: "unresolved" }),
    wireEntry({ kind: "missing-in-target", path: "v" }),
    wireEntry({ kind: "extra-in-target", path: "v" }),
    wireEntry({ kind: "value", path: "" }),
    // Kinds and targets this compare can never produce, so a canary planning
    // one would always be missed: sync_canary has no code contract and the CLI
    // runs no typed check, transform-error is typed-only, numeric-value needs
    // a normalized path the compare never sets, and a malformed diff is always
    // a whole-document diff.
    wireEntry({ target: "typed" }),
    wireEntry({ target: "typed", path: "", kind: "missing-in-target" }),
    wireEntry({ kind: "transform-error" }),
    wireEntry({ kind: "numeric-value" }),
    wireEntry({ kind: "malformed", path: "v" }),
    wireEntry({ path: "a b" }),
    wireEntry({ path: "x".repeat(513) }),
  ];
  for (const bad of invalid) {
    assert.equal(codeOf(() => load(wire({ entries: [bad] }))), "entry-invalid", JSON.stringify(bad).slice(0, 80));
  }
  assert.equal(codeOf(() => load(wire({ entries: [wireEntry(), wireEntry()] }))), "entry-duplicate");
  // A malformed raw.docs row is a whole-document diff carrying the truth's id.
  assert.equal(load(wire({ entries: [wireEntry(), wireEntry({ kind: "malformed", path: "" })] })).entries.length, 2);
  assert.equal(load(wire({ entries: [wireEntry({ id: `string:${"61".repeat(128)}` })] })).entries.length, 1);
});

test("an error names its code only, never a value from the manifest", () => {
  const bytes = encode(wire({ archive_key: "mongo/sentinel-key-2026-10-02T190000Z.archive.gz" }));
  try {
    loadCanaryManifest(bytes, signatureFile(bytes), verifier, EXPECT);
    assert.fail("expected a ManifestError");
  } catch (error) {
    assert.ok(error instanceof ManifestError);
    assert.equal(error.code, "archive-key-mismatch");
    assert.ok(!String(error.stack).includes("sentinel"));
  }
});

test("canaryKey is the {_id} key document of the canonical id", () => {
  const asBytes = (b: Uint8Array) => [...b];
  assert.deepEqual(asBytes(canaryKey(`objectId:${OID}`)), asBytes(BSON.serialize({ _id: new ObjectId(OID) })));
  assert.deepEqual(asBytes(canaryKey("string:63616e617279")), asBytes(BSON.serialize({ _id: "canary" })));
  assert.deepEqual(
    asBytes(canaryKey(`string:${Buffer.from("กข", "utf8").toString("hex")}`)),
    asBytes(BSON.serialize({ _id: "กข" })),
  );
  assert.throws(() => canaryKey("objectId:xyz"), ManifestError);
});
