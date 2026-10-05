// The archive-age guard (#3027 S6, plan §3.1 archive rule): the census and
// the loader read only an archive whose key stamp is strictly newer than the
// last ledgered purge or backfill. The key stamp is taken before mongodump
// starts, so it never postdates the data; the guard fails closed on any
// ledger it cannot read, and its messages never echo a key, a path or an
// entry's contents.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { LEDGER_ENTRIES_DIR } from "../../check-migration-ledger.mjs";
import {
  APPLY_STEP,
  ArchiveAgeError,
  archiveStampFromKey,
  assertArchiveNewerThanLastApply,
  lastLedgeredApply,
} from "../lib/archive-age.mjs";

const KEY = "mongo/railway-2026-10-01T044029Z.archive.gz";
const KEY_MS = Date.UTC(2026, 9, 1, 4, 40, 29);
const CANARY_EMAIL = "canary.person@example.invalid";
const CANARY_HOST = "canary-mongo.railway.internal";

/** A ledger entry; `appliedAt: undefined` leaves the field out. */
function entry({ stepId, appliedAt, result = "PASS", body = "Recorded." }) {
  return [
    "---",
    `step_id: ${stepId}`,
    "environment: production",
    "plan_digest: 0123456789abcdef",
    "operator: founder",
    "approver: founder",
    'approval_quote: "approved"',
    "approved_at: 2026-09-30T00:00:00Z",
    ...(appliedAt === undefined ? [] : [`applied_at: ${appliedAt}`]),
    "pre_counts: none",
    "post_counts: none",
    "run_id: dashboard",
    `result: ${result}`,
    "---",
    "",
    body,
    "",
  ].join("\n");
}

/** A temporary entries directory holding `files` (name -> text). */
function ledger(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), "archive-age-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "entries");
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** The ArchiveAgeError `fn` throws, after checking its code. */
function refusal(fn, code) {
  let caught;
  assert.throws(fn, (error) => {
    caught = error;
    return error instanceof ArchiveAgeError && error.code === code;
  });
  assert.ok(caught.message.startsWith(`${code} `), caught.message);
  return caught;
}

function assertValueFree(message, values) {
  for (const value of values) {
    assert.ok(!message.includes(value), `the message echoes a value: ${message}`);
  }
}

test("archiveStampFromKey > a backup key gives its UTC stamp in epoch ms", () => {
  assert.equal(archiveStampFromKey(KEY), KEY_MS);
  assert.equal(
    archiveStampFromKey("mongo/railway-preview-2028-02-29T235959Z.archive.gz"),
    Date.UTC(2028, 1, 29, 23, 59, 59),
  );
  assert.equal(archiveStampFromKey("mongo/r2-2026-01-01T000000Z.archive.gz"), Date.UTC(2026, 0, 1));
});

test("archiveStampFromKey > anything but an exact final backup key is refused without echoing it", () => {
  for (const key of [
    "mongo/railway-2026-13-01T044029Z.archive.gz",
    "mongo/railway-2026-00-01T044029Z.archive.gz",
    "mongo/railway-2026-09-31T044029Z.archive.gz",
    "mongo/railway-2026-02-29T044029Z.archive.gz",
    "mongo/railway-2026-10-01T244029Z.archive.gz",
    "mongo/railway-2026-10-01T046029Z.archive.gz",
    "mongo/railway-2026-10-01T044060Z.archive.gz",
    "mongo/railway-0026-10-01T044029Z.archive.gz",
    "mongo/.incoming/railway-2026-10-01T044029Z.archive.gz",
    "mongo/railway-2026-10-01T04:40:29Z.archive.gz",
    "mongo/railway-2026-10-01T044029Z.archive.gz.sha256",
    `${KEY}\n`,
    ` ${KEY}`,
    "mongo/Railway-2026-10-01T044029Z.archive.gz",
    "mongo/-2026-10-01T044029Z.archive.gz",
    "railway-2026-10-01T044029Z.archive.gz",
    "s3://bucket/mongo/railway-2026-10-01T044029Z.archive.gz",
    "mongo/railway-2026-10-01T044029.archive.gz",
    "mongo/railway-2026-10-01t044029z.archive.gz",
    "mongo/railway-2026-10-01T044029Z.archive",
    "",
  ]) {
    const error = refusal(() => archiveStampFromKey(key), "ARCHIVE_KEY_INVALID");
    if (key !== "") assertValueFree(error.message, [key.trim(), "railway-", "2026-"]);
  }
  for (const key of [undefined, null, 1_759_293_629_000, ["mongo/x"]]) {
    refusal(() => archiveStampFromKey(key), "ARCHIVE_KEY_INVALID");
  }
});

test("APPLY_STEP matches purge and backfill step ids only", () => {
  for (const id of ["purge-identity-documents", "purge-usermycashback-credentials", "backfill-gototrack-detection-retention"]) {
    assert.ok(APPLY_STEP.test(id), id);
  }
  for (const id of ["g1-processor-transfer-update", "images-off", "oplog-retention", "repurge-x", "purge", "backfill"]) {
    assert.ok(!APPLY_STEP.test(id), id);
  }
});

test("lastLedgeredApply > an empty ledger has no apply", (t) => {
  const dir = ledger(t);
  assert.equal(lastLedgeredApply({ entriesDir: dir }), null);
  writeFileSync(join(dir, ".gitkeep"), "");
  writeFileSync(join(dir, "notes.txt"), "not an entry\n");
  assert.equal(lastLedgeredApply({ entriesDir: dir }), null);
});

test("lastLedgeredApply > picks the latest applied_at across purge and backfill entries", (t) => {
  const dir = ledger(t, {
    "2026-10-02-purge-identity-documents.md": entry({
      stepId: "purge-identity-documents",
      appliedAt: "2026-10-02T10:00:00Z",
    }),
    "2026-10-04-backfill-gototrack-detection-retention.md": entry({
      stepId: "backfill-gototrack-detection-retention",
      appliedAt: '"2026-10-04T08:30:15.250Z"',
    }),
    "2026-10-03-purge-usermycashback-credentials.md": entry({
      stepId: "purge-usermycashback-credentials",
      appliedAt: "2026-10-03T23:59:59Z",
    }),
  });
  assert.deepEqual(lastLedgeredApply({ entriesDir: dir }), {
    stepId: "backfill-gototrack-detection-retention",
    entry: "2026-10-04-backfill-gototrack-detection-retention.md",
    appliedAt: Date.UTC(2026, 9, 4, 8, 30, 15, 250),
  });
});

test("lastLedgeredApply > other steps are not applies, even later ones without applied_at", (t) => {
  const dir = ledger(t, {
    "2026-10-02-purge-identity-documents.md": entry({
      stepId: "purge-identity-documents",
      appliedAt: "2026-10-02T10:00:00Z",
    }),
    "2026-10-09-g1-processor-transfer-update.md": entry({
      stepId: "g1-processor-transfer-update",
      appliedAt: "2026-10-09T00:00:00Z",
    }),
    "2026-10-10-images-off.md": entry({ stepId: "images-off" }),
  });
  assert.deepEqual(lastLedgeredApply({ entriesDir: dir }), {
    stepId: "purge-identity-documents",
    entry: "2026-10-02-purge-identity-documents.md",
    appliedAt: Date.UTC(2026, 9, 2, 10),
  });
});

test("lastLedgeredApply > a FAIL or unsigned apply still counts", (t) => {
  // A failed apply may have changed part of the data, and an entry not yet
  // signed still records a run, so neither may make an older archive usable.
  const dir = ledger(t, {
    "2026-10-02-purge-identity-documents.md": entry({
      stepId: "purge-identity-documents",
      appliedAt: "2026-10-02T10:00:00Z",
    }),
    "2026-10-02-purge-identity-documents.md.sig": "signature\n",
    "2026-10-05-purge-usermycashback-credentials.md": entry({
      stepId: "purge-usermycashback-credentials",
      appliedAt: "2026-10-05T10:00:00Z",
      result: "FAIL",
    }),
  });
  assert.equal(lastLedgeredApply({ entriesDir: dir }).stepId, "purge-usermycashback-credentials");
  writeFileSync(
    join(dir, "2026-10-06-backfill-gototrack-detection-retention.md"),
    entry({
      stepId: "backfill-gototrack-detection-retention",
      appliedAt: "2026-10-06T10:00:00Z",
      result: "ABORTED",
    }),
  );
  assert.equal(lastLedgeredApply({ entriesDir: dir }).appliedAt, Date.UTC(2026, 9, 6, 10));
});

test("lastLedgeredApply > an apply without a strict UTC applied_at fails closed", (t) => {
  for (const appliedAt of [
    undefined,
    "",
    '""',
    "<founder fills: ISO 8601 UTC timestamp of the apply>",
    "2026-10-02",
    "2026-10-02 10:00:00Z",
    "2026-10-02T10:00:00",
    "2026-10-02T10:00:00+07:00",
    "2026-10-02T10:00Z",
    "2026-10-02T10:00:00.1234Z",
    "2026-10-02T10:00:00z",
    "2026-02-30T10:00:00Z",
    "2026-10-02T24:00:00Z",
    "2026-10-02T10:00:60Z",
    "1759399200000",
    CANARY_HOST,
  ]) {
    // Dated the day before every bad value, so a value is never part of the
    // file name the message is allowed to print.
    const dir = ledger(t, {
      "2026-10-01-purge-identity-documents.md": entry({
        stepId: "purge-identity-documents",
        appliedAt,
        body: `Recorded on ${CANARY_HOST} by ${CANARY_EMAIL}.`,
      }),
    });
    const error = refusal(() => lastLedgeredApply({ entriesDir: dir }), "LEDGER_APPLY_TIME_MISSING");
    assert.ok(error.message.includes("2026-10-01-purge-identity-documents.md"), error.message);
    assertValueFree(error.message, [CANARY_EMAIL, CANARY_HOST, dir]);
    if (appliedAt) assertValueFree(error.message, [appliedAt]);
  }
});

test("lastLedgeredApply > an entry it cannot classify fails closed", (t) => {
  for (const text of [
    `No front matter. Written on ${CANARY_HOST} by ${CANARY_EMAIL}.\n`,
    `---\nstep_id: purge-identity-documents\napplied_at: 2026-10-02T10:00:00Z\n`,
    entry({ stepId: "", appliedAt: "2026-10-02T10:00:00Z", body: CANARY_EMAIL }),
  ]) {
    const dir = ledger(t, { "2026-10-02-purge-identity-documents.md": text });
    const error = refusal(() => lastLedgeredApply({ entriesDir: dir }), "LEDGER_ENTRY_UNREADABLE");
    assertValueFree(error.message, [CANARY_EMAIL, CANARY_HOST, dir]);
  }
});

test("lastLedgeredApply > a missing entries directory fails closed", (t) => {
  // entries/.gitkeep keeps the directory in every checkout, so a missing one
  // means a partial checkout or a wrong root, never an empty ledger.
  const dir = ledger(t);
  const missing = join(dir, "missing");
  const error = refusal(() => lastLedgeredApply({ entriesDir: missing }), "LEDGER_UNREADABLE");
  assert.match(error.message, /ENOENT/);
  assertValueFree(error.message, [missing, dir]);
  refusal(
    () => assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: missing }),
    "LEDGER_UNREADABLE",
  );
});

test("lastLedgeredApply > a ledger it cannot read fails closed", (t) => {
  const dir = ledger(t);
  const file = join(dir, "not-a-directory");
  writeFileSync(file, "");
  assertValueFree(refusal(() => lastLedgeredApply({ entriesDir: file }), "LEDGER_UNREADABLE").message, [file]);
  mkdirSync(join(dir, "2026-10-02-purge-identity-documents.md"));
  assertValueFree(refusal(() => lastLedgeredApply({ entriesDir: dir }), "LEDGER_UNREADABLE").message, [dir]);
  for (const entriesDir of [undefined, "", 7]) {
    refusal(() => lastLedgeredApply({ entriesDir }), "LEDGER_UNREADABLE");
  }
});

test("lastLedgeredApply > entry names and step ids that are not plain are not printed", (t) => {
  const name = `2026-10-02-purge-${CANARY_EMAIL}.md`;
  let dir = ledger(t, {
    [name]: entry({ stepId: "purge-identity-documents", appliedAt: "not a time" }),
  });
  let error = refusal(() => lastLedgeredApply({ entriesDir: dir }), "LEDGER_APPLY_TIME_MISSING");
  assertValueFree(error.message, [CANARY_EMAIL, CANARY_HOST, name]);
  dir = ledger(t, {
    [name]: entry({ stepId: `purge-${CANARY_HOST}`, appliedAt: "2026-10-02T10:00:00Z" }),
  });
  error = refusal(() => lastLedgeredApply({ entriesDir: dir }), "LEDGER_ENTRY_UNREADABLE");
  assertValueFree(error.message, [CANARY_EMAIL, CANARY_HOST, name]);
});

test("lastLedgeredApply > a step_id that is not plain kebab-case fails closed, so no apply hides behind its spelling", (t) => {
  for (const stepId of [
    "Purge-identity-documents",
    "PURGE-identity-documents",
    "purge_identity_documents",
    "purge-identity-documents.v2",
    "purge--identity-documents",
    "-purge-identity-documents",
    "Backfill-gototrack-detection-retention",
    "G1-processor-transfer-update",
  ]) {
    // The file name shares no text with the step ids, so the message can be
    // shown to print the name and never the id.
    const dir = ledger(t, {
      "2026-10-05-ledger-entry.md": entry({
        stepId,
        appliedAt: "2026-10-05T10:00:00Z",
        body: `Recorded by ${CANARY_EMAIL}.`,
      }),
    });
    const error = refusal(() => lastLedgeredApply({ entriesDir: dir }), "LEDGER_ENTRY_UNREADABLE");
    assert.ok(error.message.includes("2026-10-05-ledger-entry.md"), error.message);
    assertValueFree(error.message, [stepId, CANARY_EMAIL, dir]);
    refusal(
      () => assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: dir }),
      "LEDGER_ENTRY_UNREADABLE",
    );
  }
});

test("lastLedgeredApply > an entry that repeats step_id or applied_at fails closed, so no second line hides an apply", (t) => {
  // frontMatterFields keeps the first line of a repeated key. A non-apply
  // step_id ahead of `purge-...` would hide the apply, and an early
  // applied_at ahead of the real one would let a pre-purge archive through;
  // the KEY archive (2026-10-01) predates the 2026-10-05 apply.
  const apply = entry({
    stepId: "purge-identity-documents",
    appliedAt: "2026-10-05T10:00:00Z",
    body: `Recorded by ${CANARY_EMAIL}.`,
  });
  const other = entry({ stepId: "g1-processor-transfer-update", appliedAt: "2026-10-05T10:00:00Z" });
  for (const [text, key] of [
    [apply.replace(/^step_id: .*$/m, "step_id: images-off\n$&"), "step_id"],
    [apply.replace(/^applied_at: .*$/m, "applied_at: 2026-09-01T00:00:00Z\n$&"), "applied_at"],
    [other.replace(/^applied_at: .*$/m, "applied_at: 2026-09-01T00:00:00Z\n$&"), "applied_at"],
  ]) {
    const dir = ledger(t, { "2026-10-05-ledger-entry.md": text });
    const error = refusal(() => lastLedgeredApply({ entriesDir: dir }), "LEDGER_ENTRY_UNREADABLE");
    assert.ok(error.message.includes("2026-10-05-ledger-entry.md"), error.message);
    assert.ok(error.message.includes(` ${key} `), error.message);
    assertValueFree(error.message, [CANARY_EMAIL, dir, "images-off", "purge-identity-documents", "2026-09-01", "T10:00"]);
    refusal(
      () => assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: dir }),
      "LEDGER_ENTRY_UNREADABLE",
    );
  }
  // A repeated field the rule does not read is left to the ledger check.
  const dir = ledger(t, {
    "2026-10-05-ledger-entry.md": apply.replace(/^result: .*$/m, "$&\nresult: FAIL"),
  });
  assert.equal(lastLedgeredApply({ entriesDir: dir }).appliedAt, Date.UTC(2026, 9, 5, 10));
});

test("the repository's ledger is readable by the archive rule", () => {
  // The census tests use temporary ledgers, so this is the one test that
  // reads docs/migration/ledger/entries. CI's delivery filter and pre-push run
  // it when the ledger changes, so an apply entry without a strict applied_at
  // fails on its own PR instead of on the next unrelated one.
  const entriesDir = fileURLToPath(new URL(`../../../${LEDGER_ENTRIES_DIR}`, import.meta.url));
  assert.ok(existsSync(join(entriesDir, ".gitkeep")), "entries/.gitkeep keeps the directory tracked");
  const last = lastLedgeredApply({ entriesDir });
  if (last !== null) {
    assert.ok(APPLY_STEP.test(last.stepId));
    assert.ok(Number.isSafeInteger(last.appliedAt));
  }
});

test("assertArchiveNewerThanLastApply > the archive must be strictly newer than the last apply", (t) => {
  const at = (appliedAt) =>
    ledger(t, {
      "2026-10-01-purge-identity-documents.md": entry({
        stepId: "purge-identity-documents",
        appliedAt,
        body: `Dump checked on ${CANARY_HOST} by ${CANARY_EMAIL}.`,
      }),
    });

  // The same second: the dump may have started before the apply finished.
  let error = refusal(
    () => assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: at("2026-10-01T04:40:29Z") }),
    "ARCHIVE_NOT_NEWER_THAN_LAST_APPLY",
  );
  for (const named of [
    "purge-identity-documents",
    "2026-10-01-purge-identity-documents.md",
    "2026-10-01T04:40:29Z",
  ]) {
    assert.ok(error.message.includes(named), `${named} missing from: ${error.message}`);
  }
  assertValueFree(error.message, [KEY, CANARY_EMAIL, CANARY_HOST, tmpdir()]);

  error = refusal(
    () => assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: at("2026-10-01T05:00:00.001Z") }),
    "ARCHIVE_NOT_NEWER_THAN_LAST_APPLY",
  );
  assert.ok(error.message.includes("2026-10-01T05:00:00.001Z"), error.message);
  assert.ok(error.message.includes("2026-10-01T04:40:29Z"), error.message);

  // A millisecond after the stamp's second is still too late for that stamp.
  refusal(
    () => assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: at("2026-10-01T04:40:29.001Z") }),
    "ARCHIVE_NOT_NEWER_THAN_LAST_APPLY",
  );

  assert.deepEqual(
    assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: at("2026-10-01T04:40:28.999Z") }),
    {
      stepId: "purge-identity-documents",
      entry: "2026-10-01-purge-identity-documents.md",
      appliedAt: KEY_MS - 1,
    },
  );
});

test("assertArchiveNewerThanLastApply > with no apply ledgered any archive passes", (t) => {
  assert.equal(assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: ledger(t) }), null);
  assert.equal(
    assertArchiveNewerThanLastApply({
      archiveTime: KEY_MS,
      entriesDir: ledger(t, {
        "2026-10-09-g2-branch-protection.md": entry({ stepId: "g2-branch-protection" }),
      }),
    }),
    null,
  );
});

test("assertArchiveNewerThanLastApply > fails closed on a bad archive time or ledger", (t) => {
  for (const archiveTime of [undefined, null, Number.NaN, 1.5, "1759293629000", Number.MAX_VALUE]) {
    refusal(() => assertArchiveNewerThanLastApply({ archiveTime, entriesDir: ledger(t) }), "ARCHIVE_TIME_INVALID");
  }
  const dir = ledger(t, {
    "2026-10-02-purge-identity-documents.md": entry({ stepId: "purge-identity-documents" }),
  });
  refusal(() => assertArchiveNewerThanLastApply({ archiveTime: KEY_MS, entriesDir: dir }), "LEDGER_APPLY_TIME_MISSING");
});
