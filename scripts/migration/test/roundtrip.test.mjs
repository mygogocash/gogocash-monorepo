// The D2 roundtrip check (#3025) end to end on the #3029 synthetic archive:
// `npm run test:roundtrip -w @gogocash/data-model` over the archive with its
// one malformed document dropped must find no failure, a planted one-value
// mutation must be exactly one value-free failure, and the unfiltered archive
// must count its malformed document as the only malformed-source failure.
// A mutation under each name the fixture stores as data but that reads like
// schema (CONTRACT_GUARDED_CANARIES) must come back as `<key:undeclared>`.
// Every output is scanned for the fixture's canaries.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  BSON_TYPE,
  validateDocument,
  walkDocument,
} from "../../../packages/data-model/src/bson-walk.ts";
import { main } from "../../../packages/data-model/bin/roundtrip.ts";
import {
  D2_TRANSFORM,
  runRoundtrip,
} from "../../../packages/data-model/src/roundtrip/run.ts";
import { UNDECLARED_SEGMENT as REPORT_UNDECLARED } from "../../../packages/data-model/src/roundtrip/report-path.ts";
import {
  archiveBytes,
  gzip,
} from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import {
  CANARIES,
  CONTRACT_GUARDED_CANARIES,
  fixtureArchive,
  fixtureDocuments,
  fixtureNamespaces,
} from "./fixtures/synthetic-archive-writer.mjs";
import { plantCanary, readCanaryToken } from "../lib/canary-scan.mjs";
import { UNDECLARED_SEGMENT } from "../lib/walker.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const HMAC_ID = /^hmac:[0-9a-f]{64}$/;
const ALL_CANARIES = [...CANARIES, ...CONTRACT_GUARDED_CANARIES];

const isWellFormed = (raw) => {
  try {
    validateDocument(raw);
    return true;
  } catch {
    return false;
  }
};

/** The synthetic archive without the documents that fail validateDocument. */
function wellFormedArchive() {
  const namespaces = fixtureNamespaces();
  const docs = new Map();
  for (const { ns, raw } of fixtureDocuments()) {
    if (!isWellFormed(raw)) continue;
    docs.set(ns, [...(docs.get(ns) ?? []), raw]);
  }
  const blocks = [];
  for (const { db, collection } of namespaces) {
    const body = docs.get(`${db}.${collection}`);
    if (body !== undefined) blocks.push({ db, collection, docs: body });
  }
  for (const { db, collection, type } of namespaces) {
    if (type !== "view") blocks.push({ db, collection, eof: true });
  }
  return archiveBytes({ serverVersion: "8.0.28", namespaces, blocks });
}

async function* chunks(bytes, size = 64 * 1024) {
  for (let at = 0; at < bytes.length; at += size) {
    yield bytes.subarray(at, at + size);
  }
}

function assertNoCanary(text, where) {
  for (const canary of ALL_CANARIES) {
    assert.ok(!text.includes(canary), `${where} leaks a fixture canary`);
  }
}

const FLIPPABLE = new Set([
  BSON_TYPE.int,
  BSON_TYPE.double,
  BSON_TYPE.long,
  BSON_TYPE.date,
  BSON_TYPE.bool,
  BSON_TYPE.string,
]);
const ID_NAME = Buffer.from("_id");

/** A copy of `raw` with the low bit of one top-level value byte flipped. */
function flipOneValue(raw) {
  const out = raw.slice();
  const target = walkDocument(out).find((el) => {
    const name = Buffer.from(out.subarray(el.nameStart, el.nameEnd));
    if (name.equals(ID_NAME) || !FLIPPABLE.has(el.type)) return false;
    // A string needs at least one content byte between its length and NUL.
    return el.type !== BSON_TYPE.string || el.valueEnd - el.valueStart > 5;
  });
  assert.ok(target, "the target document has a value to flip");
  const at =
    target.type === BSON_TYPE.string
      ? target.valueStart + 4
      : target.valueStart;
  out[at] ^= 0x01;
  return out;
}

const dir = mkdtempSync(join(tmpdir(), "roundtrip-synthetic-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

test("test:roundtrip finds no failure on the well-formed synthetic archive", () => {
  const snapshot = join(dir, "synthetic.archive.gz");
  writeFileSync(snapshot, gzip(wellFormedArchive()));
  const result = spawnSync(
    "npm",
    [
      "run",
      "test:roundtrip",
      "-w",
      "@gogocash/data-model",
      "--",
      "--snapshot",
      snapshot,
      "--relation",
      "v1",
    ],
    { cwd: repoRoot, encoding: "utf8", timeout: 120_000 },
  );
  assertNoCanary(result.stdout, "stdout");
  assertNoCanary(result.stderr, "stderr");
  assert.equal(result.status, 0, result.stderr);
  // npm echoes the script first; the report is the last line.
  const line = result.stdout.trim().split("\n").at(-1);
  const report = JSON.parse(line);
  assert.equal(report.schema, "roundtrip/v1");
  assert.equal(report.self_test.ok, true);
  assert.equal(report.relation, "v1");
  assert.equal(report.disposition, "none");
  assert.equal(report.failures, 0);
  // The string-keyed usermycashbacks document round-trips, but D1's
  // CHECK (id ~ '^[0-9a-f]{24}$') refuses its key: counted, not a failure.
  assert.equal(report.key_check_rejects, 1);
  assert.deepEqual(
    report.namespaces
      .filter((ns) => ns.key_check_rejects > 0)
      .map(({ ns, key_check_rejects }) => [ns, key_check_rejects]),
    [["gogocash.usermycashbacks", 1]],
  );
  // rate_limit_hits is exclude-ephemeral (#3026): counted, not checked.
  assert.equal(report.excluded, 2);
  assert.equal(report.checked + report.excluded, report.documents);
  assert.ok(report.documents > 0);
  assert.deepEqual(report.system_skipped, [
    { ns: "admin.system.version", documents: 1 },
  ]);
});

test("a planted one-value mutation is exactly one failure, by HMAC id and path", async () => {
  const target = fixtureDocuments().find(
    ({ ns }) => ns === "gogocash.users",
  ).raw;
  let current = null;
  const report = await runRoundtrip(chunks(wellFormedArchive()), {
    relation: "v1",
    transform: {
      model: (ns) => D2_TRANSFORM.model(ns),
      toPg: (raw, model) => {
        current = raw;
        return D2_TRANSFORM.toPg(raw, model);
      },
      toMongo: (row, model) => {
        const rebuilt = D2_TRANSFORM.toMongo(row, model);
        return Buffer.from(current).equals(Buffer.from(target))
          ? flipOneValue(rebuilt)
          : rebuilt;
      },
    },
  });
  assert.equal(report.failures, 1);
  assert.equal(report.failure_kinds["not-equivalent"], 1);
  const [failure] = report.sample;
  assert.equal(failure.ns, "gogocash.users");
  assert.match(failure.id, HMAC_ID);
  assert.ok(failure.diffs.length >= 1);
  for (const diff of failure.diffs) {
    assert.deepEqual(Object.keys(diff).sort(), ["kind", "path"]);
  }
  assertNoCanary(JSON.stringify(report), "the report");
});

test("the unfiltered synthetic archive has exactly one malformed-source failure", async () => {
  const report = await runRoundtrip(chunks(fixtureArchive()), {
    relation: "v1",
  });
  assert.equal(report.failure_kinds["malformed-source"], 1);
  assert.equal(report.failures, 1);
  const [failure] = report.sample;
  assert.equal(failure.kind, "malformed-source");
  assert.equal(failure.ns, "gogocash.census_edges");
  assert.equal(failure.id, null);
  assertNoCanary(JSON.stringify(report), "the report");
});

/** A copy of `raw` with the low bit of the first value byte at `names` flipped. */
function flipAt(raw, names) {
  const out = raw.slice();
  let start = 0;
  let valueStart = -1;
  names.forEach((name, depth) => {
    const el = walkDocument(out, start, depth).find((e) =>
      Buffer.from(out.subarray(e.nameStart, e.nameEnd)).equals(
        Buffer.from(name),
      ),
    );
    assert.ok(el, "the target document holds the planted path");
    start = el.valueStart;
    valueStart = el.valueStart;
  });
  out[valueStart] ^= 0x01;
  return out;
}

/** console.log and console.error lines while `fn` runs. */
async function captured(fn) {
  const lines = { out: [], err: [] };
  const { log, error } = console;
  console.log = (line) => lines.out.push(String(line));
  console.error = (line) => lines.err.push(String(line));
  try {
    return { result: await fn(), ...lines };
  } finally {
    console.log = log;
    console.error = error;
  }
}

// The CLI imports the archive-age guard and the W0 canary reader from
// scripts/migration/lib (#3025), so this suite, which runs on every change
// under scripts/, proves both through main() on the synthetic archive.
test("the CLI refuses a stale archive key and round-trips the W0 canary on the synthetic archive", async () => {
  const snapshot = join(dir, "canary.archive.gz");
  writeFileSync(snapshot, gzip(wellFormedArchive()));
  const canaryDir = join(dir, "canary");
  plantCanary(canaryDir);
  const token = readCanaryToken(canaryDir);
  const ledger = (name, appliedAt) => {
    const entries = join(dir, `ledger-${name}`, "entries");
    mkdirSync(entries, { recursive: true });
    writeFileSync(
      join(entries, "2026-10-01-purge-identity-documents.md"),
      `---\nstep_id: purge-identity-documents\napplied_at: ${appliedAt}\nresult: PASS\n---\n\nRecorded.\n`,
    );
    return entries;
  };
  const argv = [
    "--snapshot",
    snapshot,
    "--relation",
    "v1",
    "--archive-key",
    "mongo/railway-2026-10-01T044029Z.archive.gz",
    "--canary-file",
    join(canaryDir, "canary.bson"),
  ];

  const stale = await captured(() =>
    main(argv, { ledgerEntriesDir: ledger("stale", "2026-10-01T04:40:29Z") }),
  );
  assert.equal(stale.result, 2);
  assert.deepEqual(stale.out, []);
  assert.match(
    stale.err.join("\n"),
    /^roundtrip: ARCHIVE_NOT_NEWER_THAN_LAST_APPLY /,
  );

  const fresh = await captured(() =>
    main(argv, { ledgerEntriesDir: ledger("fresh", "2026-10-01T04:40:28Z") }),
  );
  for (const text of [...fresh.out, ...fresh.err]) {
    assert.equal(
      text.includes(token),
      false,
      "the output holds the canary token",
    );
    assertNoCanary(text, "output");
  }
  assert.equal(fresh.result, 0, fresh.err.join("\n"));
  const report = JSON.parse(fresh.out[0]);
  assert.equal(report.failures, 0);
  assert.equal(report.canary_documents, 3);
  // rate_limit_hits is exclude-ephemeral (#3026): counted, not checked.
  assert.equal(report.excluded, 2);
  assert.equal(report.checked + report.excluded, report.documents);
  assert.deepEqual(
    report.namespaces.filter(({ ns }) => ns.startsWith("sync_canary.")),
    [
      {
        ns: "sync_canary.roundtrip_w0",
        model: "raw-only",
        documents: 3,
        failures: 0,
        key_check_rejects: 0,
      },
    ],
  );
});

test("the report's undeclared token is the census's", () => {
  assert.equal(REPORT_UNDECLARED, UNDECLARED_SEGMENT);
});

// Each guarded location: the namespace, which of its documents, the path of
// names to the planted value and the path the report may print for it.
const GUARDED = [
  ["gogocash.withdraws", 0, [CONTRACT_GUARDED_CANARIES[4]], "<key:undeclared>"],
  [
    "gogocash.users",
    0,
    ["consent", CONTRACT_GUARDED_CANARIES[0]],
    "consent.<key:undeclared>",
  ],
  [
    "gogocash.users",
    0,
    ["followers", CONTRACT_GUARDED_CANARIES[3]],
    "<key:undeclared>.<key:undeclared>",
  ],
  [
    "gogocash.usermycashbacks",
    0,
    ["metadata", CONTRACT_GUARDED_CANARIES[2]],
    "metadata.<key:undeclared>",
  ],
];

for (const [ns, index, names, path] of GUARDED) {
  test(`a mutation under a guarded name in ${ns} prints ${path} and no canary`, async () => {
    const target = fixtureDocuments().filter((d) => d.ns === ns)[index].raw;
    const snapshot = join(dir, "guarded.archive.gz");
    writeFileSync(snapshot, gzip(wellFormedArchive()));
    let current = null;
    const { result, out, err } = await captured(() =>
      main(["--snapshot", snapshot, "--relation", "v1"], {
        transform: {
          model: (namespace) => D2_TRANSFORM.model(namespace),
          toPg: (raw, model) => {
            current = raw;
            return D2_TRANSFORM.toPg(raw, model);
          },
          toMongo: (row, model) => {
            const rebuilt = D2_TRANSFORM.toMongo(row, model);
            return Buffer.from(current).equals(Buffer.from(target))
              ? flipAt(rebuilt, names)
              : rebuilt;
          },
        },
      }),
    );
    assertNoCanary(out.join("\n"), "stdout");
    assertNoCanary(err.join("\n"), "stderr");
    assert.equal(result, 1);
    assert.equal(out.length, 1);
    const report = JSON.parse(out[0]);
    assert.equal(report.failures, 1);
    assert.equal(report.failure_kinds["not-equivalent"], 1);
    const [failure] = report.sample;
    assert.equal(failure.ns, ns);
    assert.match(failure.id, HMAC_ID);
    assert.deepEqual(failure.diffs, [{ path, kind: "value" }]);
  });
}
