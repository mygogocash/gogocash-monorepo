// W1 S5 kit: the credential parser, the Keychain read and the fingerprint
// subcommand (design C1-C8). Fakes only; the Keychain runner refuses under
// node --test, and these tests never spawn the CLI.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FLIP_PG_ENV, parseFlipPgUrl } from "../../../apps/sync-bridge/src/config.ts";
import { KEYCHAIN_DB, CredentialError, fingerprintOf, parseConnectionString, readCredential } from "../w1-s5/credential.mjs";
import * as runners from "../w1-s5/runners.mjs";
import { main } from "../w1-s5-preview.mjs";

const SENTINEL = ["sentinel", "fixture", "pw"].join("-");
const VECTOR = "048d94ccd9d6f729";
const USER = "fixture_user";

/** A URL built at runtime from parts, so no literal credential sits in the file. */
function url({ scheme = "postgresql", userinfo = `${USER}:${SENTINEL}`, host = "db.example.test", port = "5432", database = "gogocash-preview", query = "sslmode=verify-full" } = {}) {
  const hostport = port === "" ? host : `${host}:${port}`;
  return `${scheme}://${userinfo}@${hostport}/${database}${query === "" ? "" : `?${query}`}`;
}

function codeOf(text) {
  try {
    parseConnectionString(text);
  } catch (error) {
    if (error instanceof CredentialError) return error.code;
    throw error;
  }
  return null;
}

function harness(overrides = {}) {
  const out = [];
  const err = [];
  const io = { out: (line) => out.push(line), err: (line) => err.push(line), env: {}, ...overrides };
  return { io, stdout: () => out.join("\n"), stderr: () => err.join("\n") };
}

test("C1: the vector equals the bridge's parseFlipPgUrl, and host case and an omitted port do not move it", () => {
  const text = url();
  assert.equal(parseConnectionString(text).fingerprint, VECTOR);
  assert.equal(parseFlipPgUrl({ [FLIP_PG_ENV]: text }).fingerprint, VECTOR);
  assert.equal(parseConnectionString(url({ host: "DB.example.test" })).fingerprint, VECTOR);
  assert.equal(parseConnectionString(url({ port: "" })).fingerprint, VECTOR);
  assert.equal(fingerprintOf({ host: "DB.example.test", port: 5432, database: "gogocash-preview" }), VECTOR);
});

test("C2: each refused shape fails with its one code", () => {
  const cases = [
    ["SSLMODE", url({ query: "sslmode=require" })],
    ["SSLMODE", url({ query: "sslmode=verify-ca" })],
    ["SSLMODE", url({ query: "sslmode=verify-full&sslmode=verify-full" })],
    ["PARAM", url({ query: "sslmode=verify-full&host=db.example.test" })],
    ["PARAM", url({ query: "sslmode=verify-full&options=-c" })],
    ["PARAM", url({ query: "sslmode=verify-full&sslrootcert=/x" })],
    ["HOSTS", url({ host: "a.example.test,b.example.test" })],
    ["SCHEME", url({ scheme: "mysql" })],
    ["POOLER", url({ port: "6432" })],
    ["PORT", url({ port: "5433" })],
    ["POOLER", url({ host: "abc.hyperdrive.local" })],
    ["POOLER", url({ host: "x-pooler.example.test" })],
    ["DATABASE", url({ database: "" })],
    ["PRODUCTION", url({ database: "prod-db" })],
    ["PRODUCTION", url({ userinfo: `prod_user:${SENTINEL}` })],
    ["PRODUCTION", url({ host: "prod.example.test" })],
    ["SHAPE", url({ query: "sslmode=verify-full&x=a b" })],
  ];
  for (const [code, text] of cases) assert.equal(codeOf(text), code, code);
});

test("C3: sslrootcert=system is dropped, verification is on, no connection string is kept, and JSON holds neither the password nor the host", () => {
  const parsed = parseConnectionString(url({ host: "DB.example.test", query: "sslmode=verify-full&sslrootcert=system" }));
  const config = parsed.clientConfig;
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.equal(Object.hasOwn(config, "connectionString"), false);
  assert.equal(config.host, "db.example.test");
  assert.equal(config.password, SENTINEL);
  const json = JSON.stringify(config);
  assert.ok(!json.includes(SENTINEL), "password absent from JSON");
  assert.ok(!json.includes("db.example.test") && !json.includes("DB.example.test"), "host absent from JSON");
});

test("C4: the Keychain read calls the runner with KEYCHAIN_DB, strips one trailing newline, and a missing item exits 4 naming the item", () => {
  const calls = [];
  const found = readCredential({
    connStdin: false,
    io: { isTTY: false, env: {} },
    runners: {
      keychain: (item) => {
        calls.push(item);
        return `${url()}\n`;
      },
    },
  });
  assert.equal(found, url());
  assert.deepEqual(calls, [KEYCHAIN_DB]);
  assert.deepEqual(KEYCHAIN_DB, {
    service: "GoGoCash preview PlanetScale (agent)",
    account: "agent_preview",
  });

  let caught = null;
  try {
    readCredential({
      connStdin: false,
      io: { isTTY: false, env: {} },
      runners: {
        keychain: () => {
          throw Object.assign(new Error("not found"), { code: "KEYCHAIN_NOT_FOUND" });
        },
      },
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof CredentialError);
  assert.equal(caught.exitCode, 4);
  assert.match(caught.detail, /GoGoCash preview PlanetScale \(agent\) \/ agent_preview/);
  assert.ok(!caught.detail.includes(SENTINEL));
});

test("C5: --conn-stdin from a terminal exits 2, and two piped lines exit 2", async () => {
  const tty = harness({ isTTY: true, stdin: () => `${url()}\n` });
  assert.equal(await main(["fingerprint", "--conn-stdin"], tty.io, runners), 2);
  assert.match(tty.stderr(), /pipe it/);

  const two = harness({ isTTY: false, stdin: () => `${url()}\n${url()}\n` });
  assert.equal(await main(["fingerprint", "--conn-stdin"], two.io, runners), 2);
  assert.ok(!two.stderr().includes(SENTINEL));
});

test("C6: fingerprint prints the target fingerprint, the user, the port and the database, never the host or the password", async () => {
  const h = harness({ isTTY: false, stdin: () => `${url({ host: "DB.example.test" })}\n` });
  assert.equal(await main(["fingerprint", "--conn-stdin"], h.io, runners), 0);
  const out = h.stdout();
  assert.match(out, new RegExp(`target_fingerprint: ${VECTOR}`));
  assert.match(out, new RegExp(`user: ${USER}`));
  assert.match(out, /port: 5432/);
  assert.match(out, /database: gogocash-preview/);
  for (const absent of [SENTINEL, "db.example.test", "DB.example.test"]) {
    assert.ok(!out.includes(absent) && !h.stderr().includes(absent), absent);
  }
});

test("C7 (keychain): the default Keychain runner refuses under node --test", () => {
  assert.throws(() => runners.keychain(KEYCHAIN_DB), /refusing the real keychain under node --test; inject it/);
});

test("C8: a key=value conninfo string exits with SCHEME and the runbook hint, and the input is never echoed", () => {
  const conninfo = `host=db.example.test port=5432 dbname=gogocash-preview password=${SENTINEL} sslmode=verify-full`;
  let caught = null;
  try {
    parseConnectionString(conninfo);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof CredentialError);
  assert.equal(caught.code, "SCHEME");
  assert.match(caught.hint, /store a postgresql:\/\/ URL \(runbook §3\)/);
  assert.ok(!caught.message.includes(SENTINEL) && !caught.message.includes("db.example.test"));
});

test("C-keychain: a Keychain read that fails is a precondition (exit 4) that names no value, not a crash", () => {
  const failing = {
    keychain: () => {
      throw Object.assign(new Error("keychain read failed (exit 5)"), { code: "KEYCHAIN_FAILED" });
    },
  };
  assert.throws(
    () => readCredential({ io: { isTTY: false }, runners: failing }),
    (error) => error instanceof CredentialError && error.exitCode === 4 && error.code === "KEYCHAIN_FAILED" && !error.detail.includes(SENTINEL),
  );
});
