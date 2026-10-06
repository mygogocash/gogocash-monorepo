// The compare's disposition inputs (#3017 K6): the register, its status gate,
// the HMAC key file, and parity with the bridge's
// applyDisposition(raw, register, { collection, hmacKey }). Synthetic
// registers and random keys only.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  applyDisposition,
  DispositionError,
  parseDispositionRegister,
  UnregisteredFieldError,
} from "../../../packages/data-model/src/index.ts";
import { DispositionInputError, loadDisposition } from "../src/disposition.ts";
import { doc, int32, objectId, str, sub } from "./support/archives.ts";
import {
  registerExport,
  syntheticKeyHex,
  writeKeyFile,
  writeRegister,
  type RowSpec,
} from "./support/disposition.ts";

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "compare-disposition-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

const ROWS: readonly RowSpec[] = [
  { path: "users.note", decision: "exclude-from-transform" },
  { path: "users.handle", decision: "hmac" },
  { path: "users.profile.city", decision: "keep" },
  { path: "users.tier", decision: "keep-restricted" },
  { path: "users.id_card", decision: "purge-before-migrate" },
];
const NO_HMAC_ROWS: readonly RowSpec[] = ROWS.filter((row) => row.decision !== "hmac");
const PATTERNS = [{ id: "secret", regex: "secret" }];

const OID = Uint8Array.from([0x65, 0x72, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const USER = doc(
  objectId("_id", OID),
  int32("v", 1),
  str("note", "synthetic note"),
  str("handle", "synthetic-handle"),
  sub("profile", str("city", "synthetic city")),
  str("tier", "gold"),
);

/** The error `run` throws, which must be a DispositionInputError. */
function inputError(run: () => unknown): DispositionInputError {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof DispositionInputError, `not a DispositionInputError: ${String(error)}`);
    return error;
  }
  assert.fail("no error was thrown");
}

test("an unreadable or invalid register is refused, naming its base name only", () => {
  const missing = inputError(() =>
    loadDisposition({ registerFile: join(dir, "absent.json"), registerStatus: "any" }),
  );
  assert.equal(missing.code, "register-unreadable");
  assert.equal(missing.message, "register-unreadable: absent.json");

  const notJson = join(dir, "not-json.json");
  writeFileSync(notJson, "{ not json");
  assert.equal(inputError(() => loadDisposition({ registerFile: notJson, registerStatus: "any" })).code, "register-invalid");

  const badShape = join(dir, "bad-shape.json");
  writeFileSync(badShape, JSON.stringify({ ...(registerExport(ROWS) as object), version: 2 }));
  const invalid = inputError(() => loadDisposition({ registerFile: badShape, registerStatus: "any" }));
  assert.equal(invalid.code, "register-invalid");
  assert.equal(invalid.message, "register-invalid: bad-shape.json");
  assert.ok(!invalid.message.includes(dir));
});

test("'signed' refuses a register with any proposed row; 'any' accepts it", () => {
  const registerFile = writeRegister(dir, "proposed.json", [
    ...NO_HMAC_ROWS,
    { path: "orders.memo", decision: "keep", status: "proposed" },
  ]);
  const refused = inputError(() => loadDisposition({ registerFile, registerStatus: "signed" }));
  assert.equal(refused.code, "register-not-signed");
  assert.equal(refused.message, "register-not-signed: proposed.json");
  assert.equal(typeof loadDisposition({ registerFile, registerStatus: "any" }).dispose, "function");
});

test("a register status other than signed or any is refused", () => {
  const registerFile = writeRegister(dir, "status.json", NO_HMAC_ROWS);
  const error = inputError(() =>
    loadDisposition({ registerFile, registerStatus: "maybe" as unknown as "signed" }),
  );
  assert.equal(error.code, "register-status-invalid");
});

test("a register with an hmac row and no key file is refused before any document", () => {
  const registerFile = writeRegister(dir, "hmac-no-key.json", ROWS);
  const error = inputError(() => loadDisposition({ registerFile, registerStatus: "signed" }));
  assert.equal(error.code, "hmac-key-required");
  // Without an hmac row no key is needed.
  const noHmac = writeRegister(dir, "no-hmac.json", NO_HMAC_ROWS);
  assert.equal(typeof loadDisposition({ registerFile: noHmac, registerStatus: "signed" }).dispose, "function");
});

test("the key file: a link, a mode other than 0600, a short or non-hex key are refused, never echoed", () => {
  const registerFile = writeRegister(dir, "key-rules.json", ROWS);
  const load = (hmacKeyFile: string) =>
    inputError(() => loadDisposition({ registerFile, registerStatus: "signed", hmacKeyFile }));

  const good = writeKeyFile(dir, "good.key");
  const link = join(dir, "link.key");
  symlinkSync(good.path, link);
  const keyDir = join(dir, "key-dir");
  mkdirSync(keyDir, { mode: 0o700 });
  const wide = writeKeyFile(dir, "wide.key", { mode: 0o644 });
  const group = writeKeyFile(dir, "group.key", { mode: 0o640 });
  const short = writeKeyFile(dir, "short.key", { text: syntheticKeyHex().slice(0, 62) });
  const odd = writeKeyFile(dir, "odd.key", { text: `${syntheticKeyHex()}a` });
  const nonHex = writeKeyFile(dir, "non-hex.key", { text: `${syntheticKeyHex().slice(0, 63)}g` });

  const cases: [string, string, string | null][] = [
    [join(dir, "absent.key"), "hmac-key-unreadable", null],
    [link, "hmac-key-unreadable", good.hex],
    [keyDir, "hmac-key-unreadable", null],
    [wide.path, "hmac-key-mode", wide.hex],
    [group.path, "hmac-key-mode", group.hex],
    [short.path, "hmac-key-invalid", short.hex],
    [odd.path, "hmac-key-invalid", odd.hex],
    [nonHex.path, "hmac-key-invalid", nonHex.hex],
  ];
  for (const [path, code, hex] of cases) {
    const error = load(path);
    assert.equal(error.code, code, path.slice(dir.length));
    // The code alone: no key text, no path.
    assert.equal(error.message, code);
    if (hex !== null) assert.ok(!String(error.stack).includes(hex), "the key text was echoed");
  }
});

test("dispose(ns, raw) is applyDisposition(raw, register, { collection, hmacKey }) byte for byte", () => {
  const registerFile = writeRegister(dir, "parity.json", ROWS, PATTERNS);
  const key = writeKeyFile(dir, "parity.key");
  const { dispose } = loadDisposition({ registerFile, registerStatus: "signed", hmacKeyFile: key.path });
  const register = parseDispositionRegister(JSON.parse(readFileSync(registerFile, "utf8")));
  const hmacKey = Uint8Array.from(Buffer.from(key.hex, "hex"));

  const disposed = dispose("gogocash.users", USER);
  assert.deepEqual(disposed, applyDisposition(USER, register, { collection: "users", hmacKey }));
  // The register really ran: the excluded field is gone and the hmac field rewritten.
  assert.notDeepEqual(disposed, USER);
  assert.ok(!Buffer.from(disposed).includes("synthetic note"));
  assert.ok(!Buffer.from(disposed).includes("synthetic-handle"));
  assert.ok(Buffer.from(disposed).includes("synthetic city"));

  // The collection is the namespace after its first dot; a collection with
  // no row is copied byte for byte.
  const order = doc(objectId("_id", OID), str("memo", "synthetic memo"));
  assert.deepEqual(dispose("other_db.orders", order), order);
  assert.deepEqual(dispose("gogocash.orders", order), applyDisposition(order, register, { collection: "orders", hmacKey }));

  // Failures are the bridge's own coded errors.
  const purged = doc(objectId("_id", OID), str("id_card", "synthetic id"));
  assert.throws(
    () => dispose("gogocash.users", purged),
    (error: unknown) => error instanceof DispositionError && error.code === "purged-path-present",
  );
  const tagged = doc(objectId("_id", OID), str("api_secret", "synthetic secret"));
  assert.throws(
    () => dispose("gogocash.users", tagged),
    (error: unknown) => error instanceof UnregisteredFieldError,
  );
});

test("a malformed namespace is refused", () => {
  const registerFile = writeRegister(dir, "ns.json", NO_HMAC_ROWS);
  const { dispose } = loadDisposition({ registerFile, registerStatus: "signed" });
  for (const ns of ["users", ".users", "gogocash.", ""]) {
    const error = inputError(() => dispose(ns, USER));
    assert.equal(error.code, "ns-malformed");
  }
});

test("registerSha256 is the sha256 of the register file's bytes", () => {
  const registerFile = writeRegister(dir, "sha.json", NO_HMAC_ROWS);
  const bytes = readFileSync(registerFile);
  const { registerSha256 } = loadDisposition({ registerFile, registerStatus: "signed" });
  assert.equal(registerSha256, createHash("sha256").update(bytes).digest("hex"));
  assert.match(registerSha256, /^[0-9a-f]{64}$/);
});
