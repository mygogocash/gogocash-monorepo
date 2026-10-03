import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { EXIT, main } from "../src/main.ts";

// Every path below is a throwaway file; no command reaches a database.
let dir: string;
let keyFile: string;
let shaFile: string;
// A URL the startup guard accepts, so the tests after the guard keep their
// meaning; nothing listens on port 1 and no test reaches a connection.
const PG_SENTINEL = "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=verify-full";

before(() => {
  dir = mkdtempSync(join(tmpdir(), "compare-main-"));
  keyFile = join(dir, "canary.pub.pem");
  const { publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(keyFile, publicKey.export({ type: "spki", format: "pem" }).toString());
  shaFile = join(dir, "archive.sha256");
  writeFileSync(shaFile, `${"a".repeat(64)}  archive.gz\n`);
});

after(() => rmSync(dir, { recursive: true, force: true }));

const ARGV = () => [
  "night",
  "--archive",
  join(dir, "archive.gz"),
  "--archive-key",
  "mongo/gogocash-production-2026-10-02T190000Z.archive.gz",
  "--sha256-file",
  shaFile,
  "--manifest",
  join(dir, "manifest.json"),
  "--signature",
  join(dir, "manifest.sig"),
  "--out",
  join(dir, "outcome.json"),
  "--provider",
  "local",
  "--snapshot",
  "00000003-0000001B-1",
  "--database",
  "gogocash",
];

async function run(argv: readonly string[], env: Record<string, string | undefined> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, env, {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  const text = [...stdout, ...stderr].join("\n");
  assert.ok(!text.includes("SENTINEL"), "output echoed a sentinel value");
  return { code, stdout, stderr, text };
}

const without = (flag: string) => {
  const argv = ARGV();
  const at = argv.indexOf(flag);
  argv.splice(at, 2);
  return argv;
};
const replaced = (flag: string, value: string) => {
  const argv = ARGV();
  argv[argv.indexOf(flag) + 1] = value;
  return argv;
};

test("the exit codes are pinned", () => {
  assert.deepEqual(EXIT, { COUNTING: 0, FAIL: 1, USAGE: 2, VOID: 3, REFUSED: 4, CRASH: 70, WAIT: 75 });
});

test("usage errors exit 2", async () => {
  for (const argv of [
    [],
    ["day"],
    ["night"],
    [...ARGV(), "--unknown", "x"],
    [...ARGV(), "--out", join(dir, "again.json")],
    without("--archive"),
    without("--archive-key"),
    without("--sha256-file"),
    without("--manifest"),
    without("--signature"),
    without("--out"),
    without("--provider"),
    without("--snapshot"),
    without("--database"),
    replaced("--database", "admin"),
    replaced("--database", "app.users"),
    replaced("--database", "SENTINEL db"),
    ARGV().slice(0, -1),
    replaced("--provider", "remote"),
    replaced("--archive-key", "mongo/SENTINEL.archive.gz"),
    replaced("--snapshot", "SENTINEL'; DROP"),
  ]) {
    const { code } = await run(argv, { COMPARE_PG_URL: PG_SENTINEL, COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile });
    assert.equal(code, EXIT.USAGE, JSON.stringify(argv.slice(0, 2)));
  }
});

test("a --*url* flag or a connection string argument is refused without echo", async () => {
  for (const argv of [
    [...ARGV(), "--pg-url", PG_SENTINEL],
    [...ARGV(), "--URL", "x"],
    [...ARGV(), "--deadman-url=https://SENTINEL"],
    [...ARGV(), PG_SENTINEL],
    replaced("--archive", "postgresql://SENTINEL@h/db"),
  ]) {
    const { code, text } = await run(argv, { COMPARE_PG_URL: PG_SENTINEL, COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile });
    assert.equal(code, EXIT.USAGE);
    assert.match(text, /COMPARE_PG_URL/);
  }
});

test("a missing COMPARE_PG_URL or canary key exits 2 naming the variable only", async () => {
  const pg = await run(ARGV(), { COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile });
  assert.equal(pg.code, EXIT.USAGE);
  assert.match(pg.text, /COMPARE_PG_URL is not set/);

  const key = await run(ARGV(), { COMPARE_PG_URL: PG_SENTINEL });
  assert.equal(key.code, EXIT.USAGE);
  assert.match(key.text, /COMPARE_CANARY_PUBLIC_KEY_FILE/);

  const badKey = await run(ARGV(), { COMPARE_PG_URL: PG_SENTINEL, COMPARE_CANARY_PUBLIC_KEY_FILE: shaFile });
  assert.equal(badKey.code, EXIT.USAGE);

  const badSha = await run(replaced("--sha256-file", keyFile), { COMPARE_PG_URL: PG_SENTINEL, COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile });
  assert.equal(badSha.code, EXIT.USAGE);

  const http = await run(ARGV(), {
    COMPARE_PG_URL: PG_SENTINEL,
    COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile,
    COMPARE_DEADMAN_URL: "http://SENTINEL.invalid/ping",
  });
  assert.equal(http.code, EXIT.USAGE);
  assert.match(http.text, /COMPARE_DEADMAN_URL/);
});

test("a COMPARE_PG_URL without sslmode=verify-full exits 2 naming the variable and rule only", async () => {
  // run() fails if any SENTINEL (the password, the host, a parameter value)
  // reaches the output.
  const base = "postgres://u:SENTINEL_PW@SENTINELHOST.invalid:5432/db";
  for (const query of [
    "",
    "?sslmode=require",
    "?sslmode=verify-ca",
    "?sslmode=prefer",
    "?sslmode=disable",
    "?sslmode=no-verify",
    "?sslmode=VERIFY-FULL",
    "?sslmode=",
    "?sslmode=verify-full&sslmode=disable",
    "?sslmode=verify-full&host=SENTINELHOST",
    "?sslmode=verify-full&options=x",
    "?ssl%6Dode=verify-full",
    "?sslmode=verify-full&sslrootcert=system",
  ]) {
    const { code, text } = await run(ARGV(), {
      COMPARE_PG_URL: `${base}${query}`,
      COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile,
    });
    assert.equal(code, EXIT.USAGE, `query of ${query.length} characters`);
    assert.match(text, /COMPARE_PG_URL/);
  }
  // A space in the password makes node-postgres re-encode the URL and read
  // ssl%6Dode literally, so this URL would have connected without TLS.
  const { code, text } = await run(ARGV(), {
    COMPARE_PG_URL: "postgres://u:SENTINEL PW@SENTINELHOST.invalid:5432/db?ssl%6Dode=verify-full",
    COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile,
  });
  assert.equal(code, EXIT.USAGE);
  assert.match(text, /COMPARE_PG_URL/);
});

test("NODE_TLS_REJECT_UNAUTHORIZED=0 exits 2 before any connection: it would turn off certificate checks", async () => {
  const { code, text } = await run(ARGV(), {
    COMPARE_PG_URL: PG_SENTINEL,
    COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile,
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
  });
  assert.equal(code, EXIT.USAGE);
  assert.match(text, /NODE_TLS_REJECT_UNAUTHORIZED/);
});

test("the PlanetScale provider is refused (exit 4): every capability is UNVERIFIED", async () => {
  const argv = replaced("--provider", "planetscale");
  argv.splice(argv.indexOf("--snapshot"), 2);
  const { code, text } = await run(argv, { COMPARE_PG_URL: PG_SENTINEL, COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile });
  assert.equal(code, EXIT.REFUSED);
  assert.match(text, /provider-unverified/);
});

test("the fallback flag: invalid exits 2; enabled with a ledger entry exits 4 (not built)", async () => {
  const env = { COMPARE_PG_URL: PG_SENTINEL, COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile };
  const missing = await run(ARGV(), { ...env, COMPARE_FALLBACK_RECHECK: "1" });
  assert.equal(missing.code, EXIT.USAGE);
  assert.match(missing.text, /ledger-entry-missing/);
  const invalid = await run(ARGV(), { ...env, COMPARE_FALLBACK_RECHECK: "SENTINEL" });
  assert.equal(invalid.code, EXIT.USAGE);
  const enabled = await run(ARGV(), {
    ...env,
    COMPARE_FALLBACK_RECHECK: "1",
    COMPARE_FALLBACK_LEDGER_ENTRY: "2026-10-03-compare-fallback-recheck",
  });
  assert.equal(enabled.code, EXIT.REFUSED);
  assert.match(enabled.text, /fallback-not-built/);
});

test("an unreadable archive crashes (exit 70) printing an error name and code only", async () => {
  const { code, text } = await run(ARGV(), { COMPARE_PG_URL: PG_SENTINEL, COMPARE_CANARY_PUBLIC_KEY_FILE: keyFile });
  assert.equal(code, EXIT.CRASH);
  assert.match(text, /crash: Error ENOENT/);
  assert.ok(!text.includes(dir), "the crash line names a path");
});
