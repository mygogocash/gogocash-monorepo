// census.json archive identity (#3029, plan errata 11).
//
// Synthetic archives only. The identity records the key's shape (never the
// label), a sha256 the caller passes in, the prelude server_version, and the
// first and last oplog timestamps as seconds/increment. No document value
// and no id.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  archiveBytes,
  oplogEntry,
} from "../../../packages/data-model/test/fixtures/archive-writer.ts";

import { censusFromArchive, main } from "../census.mjs";
import { createRunKey } from "../lib/hmac-ids.mjs";

const KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";
const DIGEST = "ab".repeat(32);
const SHAPE = "mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "census-identity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function* once(bytes) {
  yield bytes;
}

function archiveWithOplog(entries) {
  return archiveBytes({
    serverVersion: "8.0.28",
    namespaces: [{ db: "app", collection: "notes" }],
    blocks: [
      { db: "app", collection: "notes", eof: true },
      { db: "", collection: "oplog", docs: entries },
      { db: "", collection: "oplog", eof: true },
    ],
  });
}

test("census.json records the key shape, the caller digest, the prelude version and the oplog bounds", async () => {
  const bytes = archiveWithOplog([
    oplogEntry(1_700_000_000, 1),
    oplogEntry(1_700_000_001, 3),
  ]);
  const result = await censusFromArchive(once(bytes), {
    runKey: createRunKey(),
    expectedDatabases: ["app"],
    archiveKey: KEY,
    contentSha256: DIGEST,
  });
  assert.deepEqual(result.archive, {
    key_shape: SHAPE,
    stamp: { year: 2026, month: 10, day: 1, hour: 4, minute: 40, second: 29 },
    content_sha256: DIGEST,
    server_version: "8.0.28",
    oplog: {
      first: { seconds: 1_700_000_000, increment: 1 },
      last: { seconds: 1_700_000_001, increment: 3 },
    },
  });
  const text = JSON.stringify(result);
  assert.equal(text.includes("railway"), false);
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes("app.users"), false);
});

test("an empty oplog records no fabricated timestamp", async () => {
  const bytes = archiveBytes({
    serverVersion: "8.0.28",
    namespaces: [{ db: "app", collection: "notes" }],
    blocks: [{ db: "app", collection: "notes", eof: true }],
  });
  const result = await censusFromArchive(once(bytes), {
    runKey: createRunKey(),
    expectedDatabases: ["app"],
    archiveKey: KEY,
    contentSha256: DIGEST,
  });
  assert.equal(result.archive.server_version, "8.0.28");
  assert.equal("oplog" in result.archive, false);
});

test("a non-monotonic oplog is refused and a bad digest is not echoed", async (t) => {
  const bytes = archiveWithOplog([oplogEntry(5, 1), oplogEntry(5, 1)]);
  await assert.rejects(
    () =>
      censusFromArchive(once(bytes), {
        runKey: createRunKey(),
        expectedDatabases: ["app"],
        archiveKey: KEY,
        contentSha256: DIGEST,
      }),
    (error) => {
      assert.equal(error.code, "oplog-not-monotonic");
      return true;
    },
  );

  const dir = scratch(t);
  const ledger = join(dir, "entries");
  mkdirSync(ledger);
  const missing = join(dir, "missing.archive");
  let stderr = "";
  const bad = "not-a-digest";
  const status = await main(
    [
      "--archive",
      missing,
      "--archive-key",
      KEY,
      "--content-sha256",
      bad,
      "--expect-db",
      "app",
      "--source",
      "preview",
      "--out",
      join(dir, "out"),
    ],
    {
      ledgerEntriesDir: ledger,
      stderr: (text) => {
        stderr += text;
      },
    },
  );
  assert.equal(status, 2, stderr);
  assert.match(stderr, /CONTENT_SHA256_INVALID/);
  assert.equal(stderr.includes(bad), false);
  assert.equal(stderr.includes(KEY), false);
  assert.equal(stderr.includes(missing), false);
});
