// The forward bridge's disposition inputs (#3020 B-1): the register, its
// status gate, the HMAC key file, and the registry options handed to
// createTransformRegistry. Synthetic registers and random keys only.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DispositionInputError,
  loadDisposition,
  registryOptionsFromConfig,
} from "../src/apply/disposition-input.ts";
import { parseConfig } from "../src/config.ts";
import {
  registerExport,
  syntheticKeyHex,
  writeKeyFile,
  writeRegister,
  type RowSpec,
} from "./support/disposition-files.ts";

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "sync-bridge-disposition-"));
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

const ENV = {
  SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:9/gogocash?replicaSet=rs0",
  SYNC_BRIDGE_PG_URL: "postgresql://bridge_rw@127.0.0.1:9/gogocash?sslmode=verify-full",
};
const BIN = fileURLToPath(new URL("../bin/sync-bridge.ts", import.meta.url));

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
  assert.equal(typeof loadDisposition({ registerFile, registerStatus: "any" }).register, "object");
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
  const noHmac = writeRegister(dir, "no-hmac.json", NO_HMAC_ROWS);
  assert.equal(loadDisposition({ registerFile: noHmac, registerStatus: "signed" }).hmacKey, undefined);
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
    assert.equal(error.message, code);
    if (hex !== null) assert.ok(!String(error.stack).includes(hex), "the key text was echoed");
  }
});

test("registerSha256 is the sha256 of the register file's bytes", () => {
  const registerFile = writeRegister(dir, "sha.json", NO_HMAC_ROWS);
  const bytes = readFileSync(registerFile);
  const { registerSha256 } = loadDisposition({ registerFile, registerStatus: "signed" });
  assert.equal(registerSha256, createHash("sha256").update(bytes).digest("hex"));
  assert.match(registerSha256, /^[0-9a-f]{64}$/);
});

test("unset paths build a registry with no register; a file loads it", () => {
  assert.deepEqual(
    registryOptionsFromConfig({ registerFile: null, registerStatus: null, hmacKeyFile: null }),
    {},
  );
  const registerFile = writeRegister(dir, "options.json", NO_HMAC_ROWS);
  const options = registryOptionsFromConfig({
    registerFile,
    registerStatus: "signed",
    hmacKeyFile: null,
  });
  assert.equal(options.register?.rows.length, NO_HMAC_ROWS.length);
  assert.equal(options.hmacKey, undefined);
});

test("bin: a missing register file exits 2 with the code on stderr, before any connection", () => {
  const child = spawnSync(process.execPath, [BIN, "run"], {
    env: {
      PATH: process.env.PATH ?? "",
      ...ENV,
      SYNC_BRIDGE_REGISTER_FILE: join(dir, "absent-bin.json"),
    },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(child.status, 2, child.stderr);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /^sync-bridge: register-unreadable: absent-bin.json\n$/);
  assert.doesNotMatch(child.stderr, /could not connect/);
  assert.ok(!child.stderr.includes(dir), "the register path is never echoed");
});

test("bin: hmac key without a register file exits 2 from parseConfig", () => {
  const child = spawnSync(process.execPath, [BIN, "run"], {
    env: {
      PATH: process.env.PATH ?? "",
      ...ENV,
      SYNC_BRIDGE_HMAC_KEY_FILE: join(dir, "orphan.key"),
    },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(child.status, 2, child.stderr);
  assert.match(child.stderr, /REGISTER_FILE_MISSING/);
  assert.ok(!child.stderr.includes(dir));
});

test("parseConfig stores the absolute paths that registryOptionsFromConfig reads", () => {
  const registerFile = writeRegister(dir, "wired.json", NO_HMAC_ROWS);
  const config = parseConfig(["run"], { ...ENV, SYNC_BRIDGE_REGISTER_FILE: registerFile });
  const options = registryOptionsFromConfig(config);
  assert.equal(config.registerStatus, "signed");
  assert.equal(options.register?.rows.length, NO_HMAC_ROWS.length);
});
