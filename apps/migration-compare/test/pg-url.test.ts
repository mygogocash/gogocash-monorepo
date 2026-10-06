import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { inspect } from "node:util";

import pg from "pg";

import { pgClientConfig } from "../src/sql/pg.ts";
import { PgUrlError, verifiedPgUrlFromEnv, type PgUrlErrorCode } from "../src/sql/pg-url.ts";

// Sentinels: none of these may ever appear on a printable surface of an
// error. The user name and the parameter value are sentinels too.
const PASSWORD = "Sentinel-Pa55word";
const USER = "sentinel_pg_user";
const HOST = "sentinel-pg-host.internal";
const VALUE = "sentinel_param_value";
const SENTINELS = [PASSWORD, USER, HOST, VALUE];

const NAME = "COMPARE_PG_URL";
const BASE = `postgres://${USER}:${PASSWORD}@${HOST}:5432/gogocash`;
const VERIFIED = `${BASE}?sslmode=verify-full`;
const SSLMODE_MESSAGE = `${NAME} must set sslmode=verify-full, so the server certificate and host name are verified`;

function assertValueFree(error: PgUrlError): void {
  for (const text of [
    error.message,
    String(error),
    error.stack ?? "",
    JSON.stringify(error),
    inspect(error, { showHidden: true }),
  ]) {
    for (const sentinel of SENTINELS) {
      assert.ok(!text.includes(sentinel), `${error.code} must not echo a connection-string part`);
    }
  }
}

function refusal(env: Readonly<Record<string, string | undefined>>): PgUrlError {
  let caught: unknown;
  try {
    verifiedPgUrlFromEnv(env, NAME);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof PgUrlError, `expected a PgUrlError, got ${caught === undefined ? "no error" : "another error"}`);
  assert.equal(caught.name, "PgUrlError");
  assertValueFree(caught);
  return caught;
}

const codeOf = (url: string): PgUrlErrorCode => refusal({ [NAME]: url }).code;

test("a missing, empty or whitespace-only variable is PG_URL_MISSING, naming the variable only", () => {
  for (const env of [
    {},
    { [NAME]: undefined },
    { [NAME]: "" },
    { [NAME]: "   " },
    { [NAME]: "\t\n" },
    // Another variable holding a URL does not count.
    { OTHER: VERIFIED },
    { COMPARE_TEST_PG_URL: VERIFIED },
  ]) {
    const error = refusal(env);
    assert.equal(error.code, "PG_URL_MISSING");
    assert.equal(error.message, `${NAME} is not set`);
  }
});

test("every sslmode other than exactly verify-full is PG_URL_SSLMODE", () => {
  for (const query of [
    "",
    "?",
    "?sslmode=require",
    "?sslmode=verify-ca",
    "?sslmode=prefer",
    "?sslmode=disable",
    "?sslmode=no-verify",
    "?sslmode=allow",
    "?sslmode=VERIFY-FULL",
    "?sslmode=Verify-Full",
    "?sslmode=",
    "?sslmode",
    // Values node-postgres decodes to verify-full plus a trailing space.
    "?sslmode=verify-full%20",
    "?sslmode=verify-full+",
    `?sslmode=${VALUE}`,
    "?sslrootcert=system",
  ]) {
    const error = refusal({ [NAME]: `${BASE}${query}` });
    assert.equal(error.code, "PG_URL_SSLMODE", `query of ${query.length} characters`);
    assert.equal(error.message, SSLMODE_MESSAGE);
  }
});

test("a repeated or unknown parameter, a fragment or a non-Postgres URL is PG_URL_INVALID", () => {
  for (const url of [
    // node-postgres keeps the last of a repeated parameter, so a second
    // sslmode could quietly downgrade the first.
    `${BASE}?sslmode=verify-full&sslmode=disable`,
    `${BASE}?sslmode=disable&sslmode=verify-full`,
    `${BASE}?sslmode=verify-full&sslmode=verify-full`,
    // A name is compared as written, so an encoded name is never read as an
    // allowed one.
    `${BASE}?sslmode=verify-full&ssl%6Dode=disable`,
    `${BASE}?sslmode=verify-full&sslrootcert=system&sslrootcert=${VALUE}`,
    // Parameters node-postgres reads that would override the URL or the TLS
    // settings.
    `${BASE}?sslmode=verify-full&host=${HOST}`,
    `${BASE}?sslmode=verify-full&options=${VALUE}`,
    `${BASE}?sslmode=verify-full&ssl=${VALUE}`,
    `${BASE}?sslmode=verify-full&uselibpqcompat=true`,
    `${BASE}?sslmode=verify-full&user=${USER}`,
    `${BASE}?sslmode=verify-full&password=${PASSWORD}`,
    `${BASE}?sslmode=verify-full&port=1`,
    `${BASE}?sslmode=verify-full&${VALUE}=1`,
    `${VERIFIED}#${VALUE}`,
    `${VERIFIED}#`,
    `mysql://${USER}:${PASSWORD}@${HOST}:3306/gogocash?sslmode=verify-full`,
    `http://${USER}:${PASSWORD}@${HOST}/gogocash?sslmode=verify-full`,
    `postgres:/${HOST}/gogocash?sslmode=verify-full`,
    `postgres://?sslmode=verify-full`,
    `not a url ${PASSWORD} ${HOST}`,
  ]) {
    const error = refusal({ [NAME]: url });
    assert.equal(error.code, "PG_URL_INVALID", `URL of ${url.length} characters`);
    assert.ok(error.message.startsWith(`${NAME} `), "the message names the variable");
  }
});

test("sslmode=verify-full with an allowed parameter returns the trimmed URL", () => {
  for (const url of [
    VERIFIED,
    `${BASE}?sslmode=verify-full&sslrootcert=/etc/ssl/ca.pem`,
    `${BASE}?sslrootcert=/etc/ssl/ca.pem&sslmode=verify-full`,
    `${BASE}?sslmode=verify-full&sslrootcert=%2Fetc%2Fssl%2Fca.pem&sslcert=%2Fc.pem&sslkey=%2Fk.pem&sslnegotiation=direct`,
    `postgresql://${USER}:${PASSWORD}@${HOST}/gogocash?sslmode=verify-full`,
    `POSTGRES://${HOST}:5432/gogocash?sslmode=verify-full`,
    // A percent-encoded password is fine: the escapes are well formed.
    `postgres://${USER}:p%20w%25d@${HOST}/gogocash?sslmode=verify-full`,
  ]) {
    assert.equal(verifiedPgUrlFromEnv({ [NAME]: url }, NAME), url);
    assert.equal(verifiedPgUrlFromEnv({ [NAME]: `  ${url}\n` }, NAME), url);
  }
});

test("the error names the variable it was asked about", () => {
  assert.throws(
    () => verifiedPgUrlFromEnv({ OTHER_PG_URL: BASE }, "OTHER_PG_URL"),
    (error) => {
      assert.ok(error instanceof PgUrlError);
      assert.equal(error.code, "PG_URL_SSLMODE");
      assert.ok(error.message.startsWith("OTHER_PG_URL must set sslmode=verify-full"));
      return true;
    },
  );
});

test("no test or local setting skips the check: a plaintext URL is refused whatever else is set", () => {
  const plaintext = `postgres://postgres@127.0.0.1:55432/postgres`;
  for (const url of [plaintext, `${plaintext}?sslmode=disable`]) {
    const error = refusal({
      [NAME]: url,
      COMPARE_TEST_PG_URL: url,
      COMPARE_REQUIRE_PG: "1",
      NODE_ENV: "test",
    });
    assert.equal(error.code, "PG_URL_SSLMODE");
  }
  assert.equal(codeOf(`${BASE}?sslmode=disable`), "PG_URL_SSLMODE");
});

test("a parameter name is compared as written: a percent- or plus-encoded name is PG_URL_INVALID", () => {
  // node-postgres does not always decode a name: when the URL needs
  // re-encoding first (see the next test) it reads ssl%6Dode literally, finds
  // no sslmode and connects without TLS. The guard therefore never decodes a
  // name.
  for (const query of [
    "?ssl%6Dode=verify-full",
    "?ssl%6dode=verify-full",
    "?%73slmode=verify-full",
    "?sslmod%65=verify-full",
    "?ssl+mode=verify-full",
    "?sslmode=verify-full&sslrootcert%3D=%2Fca.pem",
    "?sslmode=verify-full&ssl%72ootcert=%2Fca.pem",
  ]) {
    assert.equal(codeOf(`${BASE}${query}`), "PG_URL_INVALID", `query of ${query.length} characters`);
  }
});

test("sslmode is compared as written: an encoded verify-full is PG_URL_SSLMODE", () => {
  for (const query of ["?sslmode=verify%2Dfull", "?sslmode=%76erify-full", "?sslmode=verify-ful%6C"]) {
    const error = refusal({ [NAME]: `${BASE}${query}` });
    assert.equal(error.code, "PG_URL_SSLMODE", `query of ${query.length} characters`);
    assert.equal(error.message, SSLMODE_MESSAGE);
  }
});

test("a URL node-postgres would re-encode before parsing is PG_URL_INVALID", () => {
  // pg-connection-string 2.14.0 runs encodeURI over a string with a space or
  // a malformed percent escape, which changes how it reads every escape; the
  // URL parser also drops tabs and newlines. The guard refuses all of these
  // so that it and the driver always read the same string.
  for (const url of [
    // The reported bypasses: each one reached the driver without TLS.
    `postgres://${USER}:p q@${HOST}/gogocash?ssl%6Dode=verify-full`,
    `postgres://${USER}:p%zz@${HOST}/gogocash?ssl%6Dode=verify-full`,
    `postgres://${USER}:${PASSWORD}@${HOST}/go cash?ssl%6Dode=verify-full`,
    // The same triggers with a plain sslmode.
    `postgres://${USER}:p q@${HOST}/gogocash?sslmode=verify-full`,
    `postgres://${USER}:p%zz@${HOST}/gogocash?sslmode=verify-full`,
    `postgres://${USER}:p%4@${HOST}/gogocash?sslmode=verify-full`,
    `postgres://${USER}:p%@${HOST}/gogocash?sslmode=verify-full`,
    `${VERIFIED}&sslrootcert=%2Fca.pem%`,
    `${VERIFIED}&sslrootcert=%2Fca.pem%a`,
    `${VERIFIED}&sslrootcert=%2Fca%2.pem`,
    // Control characters the URL parser would drop or keep.
    `postgres://${USER}:p\tq@${HOST}/gogocash?sslmode=verify-full`,
    `postgres://${USER}:${PASSWORD}@${HOST}/gogocash?ssl\nmode=verify-full`,
    `postgres://${USER}:${PASSWORD}@${HOST}/gogocash?sslmode=verify-\rfull`,
    `postgres://${USER}:p\u0000q@${HOST}/gogocash?sslmode=verify-full`,
    `postgres://${USER}:p\u007fq@${HOST}/gogocash?sslmode=verify-full`,
  ]) {
    const error = refusal({ [NAME]: url });
    assert.equal(error.code, "PG_URL_INVALID", `URL of ${url.length} characters`);
    assert.ok(error.message.startsWith(`${NAME} `), "the message names the variable");
  }
});

test("sslrootcert, sslcert and sslkey must be absolute paths: system and relative paths are PG_URL_INVALID", () => {
  // node-postgres opens the named file relative to the working directory;
  // sslrootcert=system means the system trust store only to libpq (psql).
  for (const query of [
    "sslrootcert=system",
    "sslrootcert=ca.pem",
    "sslrootcert=.%2Fca.pem",
    "sslrootcert=..%2Fca.pem",
    "sslrootcert=~%2Fca.pem",
    "sslrootcert=",
    "sslrootcert",
    `sslrootcert=${VALUE}`,
    "sslcert=client.pem",
    "sslkey=client.key",
  ]) {
    for (const url of [`${VERIFIED}&${query}`, `${BASE}?${query}&sslmode=verify-full`]) {
      const error = refusal({ [NAME]: url });
      assert.equal(error.code, "PG_URL_INVALID", `URL of ${url.length} characters`);
      assert.ok(error.message.startsWith(`${NAME} `), "the message names the variable");
    }
  }
});

test("NODE_TLS_REJECT_UNAUTHORIZED=0 is PG_TLS_VERIFY_DISABLED: it would turn off certificate checks", () => {
  // With sslmode=verify-full node-postgres passes no rejectUnauthorized to
  // tls.connect, so Node's process-wide default decides, and this variable
  // set to 0 makes that default false.
  const error = refusal({ [NAME]: VERIFIED, NODE_TLS_REJECT_UNAUTHORIZED: "0" });
  assert.equal(error.code, "PG_TLS_VERIFY_DISABLED");
  assert.ok(error.message.includes("NODE_TLS_REJECT_UNAUTHORIZED"), "the message names the variable");
  assert.ok(error.message.includes(NAME), "the message names the URL variable");
  for (const value of [undefined, "", "1"]) {
    assert.equal(verifiedPgUrlFromEnv({ [NAME]: VERIFIED, NODE_TLS_REJECT_UNAUTHORIZED: value }, NAME), VERIFIED);
  }
});

let certDir: string;
before(() => {
  certDir = mkdtempSync(join(tmpdir(), "compare-pg-url-"));
  for (const file of ["ca.pem", "client.pem", "client.key"]) writeFileSync(join(certDir, file), "not a real certificate\n");
});
after(() => rmSync(certDir, { recursive: true, force: true }));

test("every URL the guard accepts reaches node-postgres with TLS on and verification left on", () => {
  // Builds the driver's Client the way connectPg does, without connecting.
  // A URL the guard accepts must never reach the driver as plaintext.
  const ca = encodeURIComponent(join(certDir, "ca.pem"));
  const cert = join(certDir, "client.pem");
  const key = encodeURIComponent(join(certDir, "client.key"));
  const corpus = [
    VERIFIED,
    `${BASE}?sslmode=verify-full&sslrootcert=${ca}`,
    `${BASE}?sslrootcert=${ca}&sslmode=verify-full&sslcert=${cert}&sslkey=${key}`,
    `${BASE}?sslmode=verify-full&sslnegotiation=direct`,
    `${BASE}?ssl%6Dode=verify-full`,
    `postgres://${USER}:p q@${HOST}/gogocash?ssl%6Dode=verify-full`,
    `postgres://${USER}:p%zz@${HOST}/gogocash?ssl%6Dode=verify-full`,
    `postgres://${USER}:${PASSWORD}@${HOST}/go cash?ssl%6Dode=verify-full`,
    `postgres://${USER}:p%zz@${HOST}/gogocash?sslmode=verify-full&sslrootcert=${ca}`,
    `${BASE}?sslmode=verify-full&sslrootcert=system`,
  ];
  let accepted = 0;
  for (const url of corpus) {
    let ok = false;
    try {
      verifiedPgUrlFromEnv({ [NAME]: url }, NAME);
      ok = true;
    } catch (error) {
      assert.ok(error instanceof PgUrlError);
    }
    if (!ok) continue;
    accepted += 1;
    const client = new pg.Client(pgClientConfig(url));
    const ssl: unknown = client.ssl;
    assert.ok(typeof ssl === "object" && ssl !== null, `URL of ${url.length} characters reached the driver without TLS`);
    assert.notEqual((ssl as { rejectUnauthorized?: unknown }).rejectUnauthorized, false);
  }
  assert.equal(accepted, 4, "the four well-formed URLs are accepted");
});
