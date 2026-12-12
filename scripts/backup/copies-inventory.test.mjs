import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  COPY_IDS,
  DEPOT_REPO,
  PINNED_ARCHIVE_KEY,
  RAILWAY_PROJECT_QUERY,
  assertReadOnly,
  formatJson,
  formatText,
  main,
  parseArgs,
  runInventory,
} from "./copies-inventory.mjs";

// Everything here runs against recorded command output. No test starts a
// vendor CLI or opens a connection: each run gets a fake `exec` that answers
// from a table of exact argument lists, and the two runs that start the real
// script put an empty directory on PATH.

const SCRIPT = fileURLToPath(new URL("./copies-inventory.mjs", import.meta.url));
const NOW = new Date("2026-12-12T15:00:00.000Z");
const BUCKET = "fixture-bucket";
const ACCOUNT = "fixture-account";
const DEPOT_ORG = "org-one";
const CONFIG = {
  r2: { accountId: ACCOUNT, bucket: BUCKET },
  railway: { expectedProjectIds: ["proj-one"] },
  atlas: { expectedProjectIds: ["atlas-one"] },
  depot: { orgId: DEPOT_ORG },
};
const DRILL_PATH = ".depot/workflows/mongo-restore-drill.yml";

const r2Argv = (verb, prefix) => [
  "aws",
  "s3api",
  verb,
  "--bucket",
  BUCKET,
  "--prefix",
  prefix,
  "--endpoint-url",
  `https://${ACCOUNT}.r2.cloudflarestorage.com`,
  "--region",
  "auto",
  "--output",
  "json",
  "--no-paginate",
];
const R2_ARGV = r2Argv("list-objects-v2", "mongo/");
const R2_UPLOADS_ARGV = r2Argv("list-multipart-uploads", "mongo/.incoming/");
const RAILWAY_LIST_ARGV = ["railway", "list", "--json"];
const railwayProjectArgv = (id) => [
  "railway",
  "api",
  RAILWAY_PROJECT_QUERY,
  "--raw-var",
  `id=${id}`,
  "--compact",
];
const ATLAS_PROJECTS_ARGV = [
  "atlas",
  "api",
  "projects",
  "listGroups",
  "--itemsPerPage",
  "500",
];
const atlasClustersArgv = (id) => [
  "atlas",
  "api",
  "clusters",
  "listClusters",
  "--groupId",
  id,
  "--includeDeletedWithRetainedBackups",
  "--itemsPerPage",
  "500",
];
const DEPOT_RUNS_ARGV = [
  "depot",
  "ci",
  "workflow",
  "list",
  "--org",
  DEPOT_ORG,
  "--repo",
  DEPOT_REPO,
  "--name",
  "Mongo Restore Drill",
  "-n",
  "200",
  "--output",
  "json",
];
const depotArtifactsArgv = (runId, workflowId) => [
  "depot",
  "ci",
  "artifacts",
  "list",
  runId,
  "--workflow",
  workflowId,
  "--org",
  DEPOT_ORG,
  "--output",
  "json",
];

const ok = (value) => ({
  status: 0,
  stdout: typeof value === "string" ? value : JSON.stringify(value),
  stderr: "",
});
const fail = (stderr, status = 1) => ({ status, stdout: "", stderr });
const missing = () => ({ status: null, stdout: "", stderr: "", error: "ENOENT" });
const timedOut = () => ({ status: null, stdout: "", stderr: "", error: "ETIMEDOUT" });

const object = (key, size, modified = "2026-12-01T17:00:12.000Z") => ({
  Key: key,
  Size: size,
  LastModified: modified,
  ETag: '"etag"',
  StorageClass: "STANDARD",
});
// The raw reply of one `list-objects-v2 --no-paginate` call. A listing with
// nothing in it has no Contents, but it still says `IsTruncated: false`.
const listing = (objects = [], extra = {}) => ({
  IsTruncated: false,
  KeyCount: objects.length,
  MaxKeys: 1000,
  Name: BUCKET,
  Prefix: "mongo/",
  ...(objects.length > 0 ? { Contents: objects } : {}),
  ...extra,
});
const upload = (key, initiated = "2026-12-11T17:00:05.000Z") => ({
  UploadId: "upload-1",
  Key: key,
  Initiated: initiated,
  StorageClass: "STANDARD",
});
// The raw reply of one `list-multipart-uploads --no-paginate` call.
const uploadsReply = (uploads = [], extra = {}) => ({
  IsTruncated: false,
  Bucket: BUCKET,
  Prefix: "mongo/.incoming/",
  MaxUploads: 1000,
  ...(uploads.length > 0 ? { Uploads: uploads } : {}),
  ...extra,
});
const graphql = (id, services, volumes) => ({
  data: {
    project: {
      id,
      services: { edges: services.map((node) => ({ node: { id: node } })) },
      volumes: { edges: volumes.map((node) => ({ node: { id: node } })) },
    },
  },
});
const drillRun = (
  runId,
  workflowId,
  status,
  createdAt = "2026-12-08T05:00:03Z",
  path = DRILL_PATH,
) => ({
  workflow_id: workflowId,
  name: "Mongo Restore Drill",
  workflow_path: path,
  repo: DEPOT_REPO,
  status,
  trigger: "schedule",
  run_id: runId,
  sha: "a".repeat(40),
  head_sha: "b".repeat(40),
  created_at: createdAt,
  job_counts: { total: 1, queued: 0, waiting: 0, running: 0, finished: 1, failed: 0, cancelled: 0, skipped: 0 },
});
const artifact = (id, runId, size) => ({
  artifact_id: id,
  run_id: runId,
  workflow_id: "wf-1",
  workflow_path: DRILL_PATH,
  job_id: "job-1",
  job_key: "restore-drill",
  attempt_id: "attempt-1",
  attempt: 1,
  name: "restore-report",
  size_bytes: size,
  created_at: "2026-12-08T05:20:00Z",
});

// Every provider answers "nothing here". The base for every other scenario.
const GONE = [
  [R2_ARGV, ok(listing())],
  [R2_UPLOADS_ARGV, ok(uploadsReply())],
  [RAILWAY_LIST_ARGV, ok([{ id: "proj-one", name: "one" }])],
  [railwayProjectArgv("proj-one"), ok(graphql("proj-one", [], []))],
  [
    ATLAS_PROJECTS_ARGV,
    ok({ links: [], results: [{ id: "atlas-one", name: "a", clusterCount: 0 }], totalCount: 1 }),
  ],
  [atlasClustersArgv("atlas-one"), ok({ links: [], results: [], totalCount: 0 })],
  [DEPOT_RUNS_ARGV, ok([drillRun("run-1", "wf-1", "finished")])],
  [depotArtifactsArgv("run-1", "wf-1"), ok({ artifacts: [] })],
];
const GONE_HOLDERS = {
  holders: [
    { role: "holder-a", status: "gone", confirmed_at: "2026-12-10T03:00:00Z" },
    { role: "holder-b", status: "gone", confirmed_at: "2026-12-11T09:30:00Z" },
  ],
};

function withTable(base, ...overrides) {
  const byArgv = new Map(base.map(([argv, result]) => [JSON.stringify(argv), result]));
  for (const [argv, result] of overrides) byArgv.set(JSON.stringify(argv), result);
  return [...byArgv].map(([key, result]) => [JSON.parse(key), result]);
}

async function inventory(table, options = {}) {
  const answers = new Map(table.map(([argv, result]) => [JSON.stringify(argv), result]));
  const calls = [];
  const unexpected = [];
  const exec = async (file, args) => {
    const argv = [file, ...args];
    calls.push(argv);
    const hit = answers.get(JSON.stringify(argv));
    if (!hit) {
      unexpected.push(argv);
      return missing();
    }
    return hit;
  };
  const report = await runInventory({
    exec,
    config: CONFIG,
    holders: null,
    now: NOW,
    ...options,
  });
  assert.deepEqual(unexpected, [], "every command the probes ran was expected");
  return { report, calls };
}

const row = (report, id) => report.copies.find((copy) => copy.id === id);

test("the inventory covers every copy, in a fixed order", async () => {
  assert.deepEqual(COPY_IDS, [
    "railway-services",
    "railway-volumes",
    "railway-backups",
    "r2-archives",
    "r2-incoming",
    "r2-pinned-archive",
    "atlas-clusters",
    "depot-restore-drill",
    "team-machines",
  ]);
  const { report } = await inventory(GONE);
  assert.deepEqual(
    report.copies.map((copy) => copy.id),
    COPY_IDS,
  );
});

// --- R2 --------------------------------------------------------------------

test("R2: archives, sidecars, partial uploads and the pinned archive are told apart", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      R2_ARGV,
      ok(
        listing([
          object("mongo/railway-2026-12-09T170003Z.archive.gz", 1_300_000_000, "2026-12-09T17:09:10.000Z"),
          object("mongo/railway-2026-12-09T170003Z.archive.gz.sha256", 65, "2026-12-09T17:09:11.000Z"),
          object("mongo/railway-2026-12-10T170002Z.archive.gz", 1_310_000_000, "2026-12-10T17:09:30.000Z"),
          object("mongo/.incoming/railway-2026-12-11T170001Z.archive.gz", 400_000_000, "2026-12-11T17:03:00.000Z"),
          object(PINNED_ARCHIVE_KEY, 194_561_472, "2026-07-28T04:41:50.000Z"),
          object(`${PINNED_ARCHIVE_KEY}.sha256`, 65, "2026-07-28T04:41:51.000Z"),
          object("mongo/notes.json", 12, "2026-12-10T17:00:00.000Z"),
          object("mongo/", 0, "2026-07-01T00:00:00.000Z"),
        ]),
      ),
    ]),
  );

  const archives = row(report, "r2-archives");
  assert.equal(archives.status, "present");
  assert.deepEqual(archives.counts, { archives: 2, sidecars: 1, other: 1 });
  assert.equal(archives.bytes, 1_300_000_000 + 65 + 1_310_000_000 + 12);
  assert.equal(archives.oldest, "2026-12-09T17:09:10.000Z");
  assert.equal(archives.newest, "2026-12-10T17:09:30.000Z");

  const incoming = row(report, "r2-incoming");
  assert.equal(incoming.status, "present");
  assert.deepEqual(incoming.counts, { objects: 1, uploads: 0 });
  assert.equal(incoming.bytes, 400_000_000);

  const pinned = row(report, "r2-pinned-archive");
  assert.equal(pinned.status, "present");
  assert.deepEqual(pinned.counts, { objects: 2 });
  assert.equal(pinned.bytes, 194_561_472 + 65);
  assert.equal(pinned.oldest, "2026-07-28T04:41:50.000Z");
});

test("R2: a leftover partial upload alone makes only r2-incoming present", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      R2_ARGV,
      ok(listing([object("mongo/.incoming/railway-2026-12-11T170001Z.archive.gz", 5)])),
    ]),
  );
  assert.equal(row(report, "r2-incoming").status, "present");
  assert.equal(row(report, "r2-archives").status, "gone");
  assert.equal(row(report, "r2-pinned-archive").status, "gone");
});

test("R2: the pinned archive alone makes only r2-pinned-archive present", async () => {
  const { report } = await inventory(
    withTable(GONE, [R2_ARGV, ok(listing([object(PINNED_ARCHIVE_KEY, 194_561_472)]))]),
  );
  assert.equal(row(report, "r2-pinned-archive").status, "present");
  assert.equal(row(report, "r2-archives").status, "gone");
  assert.equal(row(report, "r2-incoming").status, "gone");
});

// A listing with nothing in it still prints an object that says it is complete.
for (const [name, stdout] of [
  ["a reply with no Contents", JSON.stringify(listing())],
  ["an empty Contents list", JSON.stringify(listing([], { Contents: [] }))],
  ["only a zero-byte folder marker", JSON.stringify(listing([object("mongo/", 0)]))],
]) {
  test(`R2: ${name} from a complete listing means gone`, async () => {
    const { report } = await inventory(
      withTable(GONE, [R2_ARGV, { status: 0, stdout, stderr: "" }]),
    );
    for (const id of ["r2-archives", "r2-incoming", "r2-pinned-archive"]) {
      assert.equal(row(report, id).status, "gone", id);
    }
    assert.deepEqual(row(report, "r2-archives").counts, { archives: 0, sidecars: 0, other: 0 });
    assert.deepEqual(row(report, "r2-incoming").counts, { objects: 0, uploads: 0 });
    assert.deepEqual(row(report, "r2-pinned-archive").counts, { objects: 0 });
  });
}

test("R2: a reply that leaves out KeyCount still reads; only a KeyCount that disagrees with the list is refused", async () => {
  const without = (value, key) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
  const found = listing([object("mongo/railway-2026-12-09T170003Z.archive.gz", 1500, "2026-12-09T17:09:10.000Z")]);
  const present = await inventory(withTable(GONE, [R2_ARGV, ok(without(found, "KeyCount"))]));
  assert.equal(row(present.report, "r2-archives").status, "present");
  const empty = await inventory(withTable(GONE, [R2_ARGV, ok(without(listing(), "KeyCount"))]));
  assert.equal(row(empty.report, "r2-archives").status, "gone");
  const matching = await inventory(withTable(GONE, [R2_ARGV, ok(found)]));
  assert.equal(row(matching.report, "r2-archives").status, "present");
});

test("R2: the upload listing and the key listing run with --no-paginate, so each reply says whether it was cut short", async () => {
  const { calls } = await inventory(GONE);
  const aws = calls.filter(([file]) => file === "aws");
  // The uploads come first: see the test below for why the order matters.
  assert.deepEqual(aws, [R2_UPLOADS_ARGV, R2_ARGV]);
  for (const argv of aws) assert.equal(argv.at(-1), "--no-paginate");
});

// A backup streams its dump as an upload, so while it runs it is in the upload
// listing and not in the key listing, and once it finishes it is the other way
// round. The two listings are two calls, so the upload can finish between them.
test("R2: a backup that finishes between the two listings is still seen, because the uploads are listed first", async () => {
  const answers = new Map(GONE.map(([argv, result]) => [JSON.stringify(argv), result]));
  const key = "mongo/.incoming/railway-2026-12-12T170001Z.archive.gz";
  let awsCalls = 0;
  const exec = async (file, args) => {
    const argv = JSON.stringify([file, ...args]);
    if (file !== "aws") return answers.get(argv) ?? missing();
    // The upload is still running at the first aws call and has finished by the second.
    const finished = awsCalls > 0;
    awsCalls += 1;
    if (argv === JSON.stringify(R2_UPLOADS_ARGV)) return ok(uploadsReply(finished ? [] : [upload(key)]));
    if (argv === JSON.stringify(R2_ARGV)) return ok(listing(finished ? [object(key, 400_000_000)] : []));
    return missing();
  };
  const report = await runInventory({ exec, config: CONFIG, holders: null, now: NOW });
  assert.equal(awsCalls, 2);
  assert.equal(row(report, "r2-incoming").status, "present");
});

// --- R2: unfinished multipart uploads --------------------------------------

test("R2: an unfinished multipart upload under mongo/.incoming/ is present although the key listing is empty", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      R2_UPLOADS_ARGV,
      ok(
        uploadsReply([
          upload("mongo/.incoming/railway-2026-12-11T170001Z.archive.gz", "2026-12-11T17:00:05.000Z"),
          upload("mongo/.incoming/railway-2026-12-12T170001Z.archive.gz", "2026-12-12T17:00:07.000Z"),
        ]),
      ),
    ]),
  );
  const incoming = row(report, "r2-incoming");
  assert.equal(incoming.status, "present");
  assert.deepEqual(incoming.counts, { objects: 0, uploads: 2 });
  assert.equal(incoming.bytes, undefined, "an unfinished upload is not sized");
  assert.equal(incoming.oldest, "2026-12-11T17:00:05.000Z");
  assert.equal(incoming.newest, "2026-12-12T17:00:07.000Z");
  assert.equal(row(report, "r2-archives").status, "gone");
  assert.equal(row(report, "r2-pinned-archive").status, "gone");
});

test("R2: a completed object and an unfinished upload under mongo/.incoming/ are counted together", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [R2_ARGV, ok(listing([object("mongo/.incoming/a.archive.gz", 300, "2026-12-10T17:03:00.000Z")]))],
      [R2_UPLOADS_ARGV, ok(uploadsReply([upload("mongo/.incoming/b.archive.gz", "2026-12-11T17:00:05.000Z")]))],
    ),
  );
  const incoming = row(report, "r2-incoming");
  assert.equal(incoming.status, "present");
  assert.deepEqual(incoming.counts, { objects: 1, uploads: 1 });
  assert.equal(incoming.bytes, 300);
  assert.equal(incoming.oldest, "2026-12-10T17:03:00.000Z");
  assert.equal(incoming.newest, "2026-12-11T17:00:05.000Z");
});

for (const [name, result, reason] of [
  ["the upload listing fails", fail("boom", 254), "cli-failed"],
  ["the upload listing is refused", fail("An error occurred (AccessDenied) when calling the ListMultipartUploads operation", 254), "credentials-rejected"],
  ["the upload listing times out", timedOut(), "timeout"],
  ["the upload listing is blank", ok(""), "output-unparsed"],
  ["the upload listing is not JSON", ok("nope"), "output-unparsed"],
  ["the upload listing leaves out IsTruncated", ok({ Bucket: BUCKET }), "output-unparsed"],
  ["the upload listing is cut short", ok(uploadsReply([], { IsTruncated: true, NextKeyMarker: "k", NextUploadIdMarker: "u" })), "listing-incomplete"],
  ["the upload listing carries a marker for more", ok(uploadsReply([], { NextKeyMarker: "k" })), "listing-incomplete"],
  ["an upload entry lies outside the prefix", ok(uploadsReply([upload("mongo/other.archive.gz")])), "output-unparsed"],
  ["an upload entry has no usable date", ok(uploadsReply([upload("mongo/.incoming/a.archive.gz", "not a date")])), "output-unparsed"],
  ["Uploads is not a list", ok(uploadsReply([], { Uploads: "nope" })), "output-unparsed"],
  ["Uploads is null, which is not an empty list", ok(uploadsReply([], { Uploads: null })), "output-unparsed"],
]) {
  test(`R2: r2-incoming is unknown when ${name}, and the other two R2 rows are not affected`, async () => {
    const { report } = await inventory(withTable(GONE, [R2_UPLOADS_ARGV, result]));
    assert.equal(row(report, "r2-incoming").status, "unknown");
    assert.equal(row(report, "r2-incoming").reason, reason);
    assert.equal(row(report, "r2-archives").status, "gone");
    assert.equal(row(report, "r2-pinned-archive").status, "gone");
  });
}

test("R2: an object already shown under mongo/.incoming/ keeps r2-incoming present when the upload listing fails", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [R2_ARGV, ok(listing([object("mongo/.incoming/a.archive.gz", 300)]))],
      [R2_UPLOADS_ARGV, fail("boom", 254)],
    ),
  );
  const incoming = row(report, "r2-incoming");
  assert.equal(incoming.status, "present");
  assert.deepEqual(incoming.counts, { objects: 1 });
});

test("R2: the upload listing is asked for first, and a failed key listing still leaves every R2 row unknown", async () => {
  const { report, calls } = await inventory(withTable(GONE, [R2_ARGV, fail("boom")]));
  assert.deepEqual(
    calls.filter(([file]) => file === "aws"),
    [R2_UPLOADS_ARGV, R2_ARGV],
  );
  for (const id of ["r2-archives", "r2-incoming", "r2-pinned-archive"]) {
    assert.equal(row(report, id).status, "unknown", id);
    assert.equal(row(report, id).reason, "cli-failed", id);
  }
});

for (const [name, result, reason] of [
  ["the aws command is missing", missing(), "cli-missing"],
  ["the aws command times out", timedOut(), "timeout"],
  [
    "the bucket name is not found (a typo reads the same as a deleted bucket)",
    fail("An error occurred (NoSuchBucket) when calling the ListObjectsV2 operation: The specified bucket does not exist", 254),
    "bucket-not-found",
  ],
  [
    "the credential is rejected",
    fail("An error occurred (AccessDenied) when calling the ListObjectsV2 operation: Access Denied", 254),
    "credentials-rejected",
  ],
  [
    "the access key is invalid",
    fail("An error occurred (InvalidAccessKeyId) when calling the ListObjectsV2 operation", 254),
    "credentials-rejected",
  ],
  ["the command fails for another reason", fail("boom"), "cli-failed"],
  ["the output is not JSON", ok("Traceback (most recent call last)"), "output-unparsed"],
  ["the output is a JSON array", ok([]), "output-unparsed"],
  ["the output is blank (an empty listing still prints a reply, so silence proves nothing)", ok(""), "output-unparsed"],
  ["the output is only whitespace", ok("  \n"), "output-unparsed"],
  ["the reply leaves out IsTruncated, so nothing says it is complete", ok({ Contents: [] }), "output-unparsed"],
  ["the reply is only a charge note", ok({ RequestCharged: null }), "output-unparsed"],
  ["IsTruncated is not a boolean", ok(listing([], { IsTruncated: "false" })), "output-unparsed"],
  ["Contents is not a list", ok(listing([], { Contents: "nope" })), "output-unparsed"],
  // A reply that names a list must hold a real one. `Contents: null` beside a
  // KeyCount of 1 is a reply that returned a key and hid it.
  ["Contents is null although KeyCount says a key came back", ok(listing([], { KeyCount: 1, Contents: null })), "output-unparsed"],
  ["Contents is null on an otherwise empty listing", ok(listing([], { Contents: null })), "output-unparsed"],
  ["KeyCount says a key came back but Contents is left out", ok(listing([], { KeyCount: 1 })), "output-unparsed"],
  ["KeyCount is larger than the list", ok(listing([object("mongo/a.archive.gz", 1)], { KeyCount: 2 })), "output-unparsed"],
  ["KeyCount is smaller than the list", ok(listing([object("mongo/a.archive.gz", 1), object("mongo/b.archive.gz", 1)], { KeyCount: 1 })), "output-unparsed"],
  ["KeyCount is not a number", ok(listing([], { KeyCount: "0" })), "output-unparsed"],
  ["KeyCount is null", ok(listing([], { KeyCount: null })), "output-unparsed"],
  ["an entry has no usable key", ok(listing([{ Key: 5, Size: 1, LastModified: "2026-12-01T00:00:00Z" }])), "output-unparsed"],
  ["an entry has a negative size", ok(listing([object("mongo/a.archive.gz", -1)])), "output-unparsed"],
  ["an entry has no usable date", ok(listing([object("mongo/a.archive.gz", 1, "not a date")])), "output-unparsed"],
  ["an entry lies outside the prefix", ok(listing([object("other/a.archive.gz", 1)])), "output-unparsed"],
  ["the listing says it was cut short", ok(listing([object("mongo/a.archive.gz", 1)], { NextToken: "t" })), "listing-incomplete"],
  ["the listing carries a continuation token", ok(listing([object("mongo/a.archive.gz", 1)], { NextContinuationToken: "t" })), "listing-incomplete"],
  ["the listing says it is truncated", ok(listing([], { IsTruncated: true })), "listing-incomplete"],
]) {
  test(`R2: unknown when ${name}`, async () => {
    const { report } = await inventory(withTable(GONE, [R2_ARGV, result]));
    for (const id of ["r2-archives", "r2-incoming", "r2-pinned-archive"]) {
      assert.equal(row(report, id).status, "unknown", id);
      assert.equal(row(report, id).reason, reason, id);
    }
  });
}

test("R2: no bucket configured is unknown and runs no aws command", async () => {
  const table = GONE.filter(([argv]) => argv[0] !== "aws");
  const { report, calls } = await inventory(table, { config: { r2: null } });
  for (const id of ["r2-archives", "r2-incoming", "r2-pinned-archive"]) {
    assert.equal(row(report, id).status, "unknown", id);
    assert.equal(row(report, id).reason, "not-configured", id);
  }
  assert.ok(calls.every(([file]) => file !== "aws"));
});

test("R2: an account or bucket name that is not a plain name is refused by the guard before any command runs", async () => {
  for (const r2 of [
    { accountId: ACCOUNT, bucket: "bucket; rm -rf /" },
    { accountId: ACCOUNT, bucket: "--delete" },
    { accountId: "evil.example/x", bucket: BUCKET },
    { accountId: "-account", bucket: BUCKET },
  ]) {
    const table = GONE.filter(([argv]) => argv[0] !== "aws");
    const { report, calls } = await inventory(table, { config: { r2 } });
    for (const id of ["r2-archives", "r2-incoming", "r2-pinned-archive"]) {
      assert.equal(row(report, id).status, "unknown", JSON.stringify(r2));
      assert.equal(row(report, id).reason, "command-refused", JSON.stringify(r2));
    }
    assert.ok(
      calls.every(([file]) => file !== "aws"),
      JSON.stringify(r2),
    );
  }
});

// --- Railway ---------------------------------------------------------------

test("Railway: services and a volume are counted over every project", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [RAILWAY_LIST_ARGV, ok([{ id: "proj-one" }, { id: "proj-two" }])],
      [railwayProjectArgv("proj-one"), ok(graphql("proj-one", ["svc-1", "svc-2"], ["vol-1"]))],
      [railwayProjectArgv("proj-two"), ok(graphql("proj-two", ["svc-3"], []))],
    ),
  );
  const services = row(report, "railway-services");
  assert.equal(services.status, "present");
  assert.deepEqual(services.counts, { projects: 2, services: 3 });
  const volumes = row(report, "railway-volumes");
  assert.equal(volumes.status, "present");
  assert.deepEqual(volumes.counts, { projects: 2, volumes: 1 });
  const backups = row(report, "railway-backups");
  assert.equal(backups.status, "unknown");
  assert.equal(backups.reason, "backups-not-listed");
});

test("Railway: deleting the services leaves the volume, so volumes stay present", async () => {
  const { report } = await inventory(
    withTable(GONE, [railwayProjectArgv("proj-one"), ok(graphql("proj-one", [], ["vol-1"]))]),
  );
  assert.equal(row(report, "railway-services").status, "gone");
  assert.equal(row(report, "railway-volumes").status, "present");
  assert.equal(row(report, "railway-backups").status, "unknown");
});

test("Railway: no service and no volume means gone, and backups follow the volume", async () => {
  const { report } = await inventory(GONE);
  assert.equal(row(report, "railway-services").status, "gone");
  assert.deepEqual(row(report, "railway-services").counts, { projects: 1, services: 0 });
  assert.equal(row(report, "railway-volumes").status, "gone");
  const backups = row(report, "railway-backups");
  assert.equal(backups.status, "gone");
  assert.equal(backups.basis, "derived");
});

test("Railway: an account that lists no project is unknown, not gone", async () => {
  const { report } = await inventory(withTable(GONE, [RAILWAY_LIST_ARGV, ok([])]));
  for (const id of ["railway-services", "railway-volumes", "railway-backups"]) {
    assert.equal(row(report, id).status, "unknown", id);
    assert.equal(row(report, id).reason, "no-projects-visible", id);
  }
});

// A login that sees some other project reads as "nothing here" too, so absence
// is believed only when the project ids the operator named are all visible.
test("Railway: absence is believed when every expected project is visible, extra projects included", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [RAILWAY_LIST_ARGV, ok([{ id: "proj-one" }, { id: "proj-two" }])],
      [railwayProjectArgv("proj-two"), ok(graphql("proj-two", [], []))],
    ),
  );
  for (const id of ["railway-services", "railway-volumes", "railway-backups"]) {
    assert.equal(row(report, id).status, "gone", id);
  }
  assert.deepEqual(row(report, "railway-services").counts, { projects: 2, services: 0 });
});

for (const [name, railway, reason] of [
  ["no project ids were named", undefined, "scope-not-set"],
  ["the named list is empty", { expectedProjectIds: [] }, "scope-not-set"],
  ["a named id is not a string", { expectedProjectIds: ["proj-one", 5] }, "scope-not-set"],
  ["the named ids are not a list", { expectedProjectIds: "proj-one" }, "scope-not-set"],
  ["one named project is not visible", { expectedProjectIds: ["proj-one", "proj-elsewhere"] }, "scope-project-missing"],
  ["only an unrelated project is visible", { expectedProjectIds: ["proj-elsewhere"] }, "scope-project-missing"],
]) {
  test(`Railway: an empty reading is unknown, not gone, when ${name}`, async () => {
    const { report } = await inventory(GONE, { config: { ...CONFIG, railway } });
    for (const id of ["railway-services", "railway-volumes", "railway-backups"]) {
      assert.equal(row(report, id).status, "unknown", id);
      assert.equal(row(report, id).reason, reason, id);
    }
  });
}

test("Railway: a service or volume that is found is present even when no project ids were named", async () => {
  const { report } = await inventory(
    withTable(GONE, [railwayProjectArgv("proj-one"), ok(graphql("proj-one", ["svc-1"], ["vol-1"]))]),
    { config: { ...CONFIG, railway: undefined } },
  );
  assert.equal(row(report, "railway-services").status, "present");
  assert.equal(row(report, "railway-volumes").status, "present");
  assert.equal(row(report, "railway-backups").status, "unknown");
  assert.equal(row(report, "railway-backups").reason, "backups-not-listed");
});

for (const [name, result, reason] of [
  ["the railway command is missing", missing(), "cli-missing"],
  ["the project list fails", fail("Unauthorized"), "cli-failed"],
  ["the project list is not JSON", ok("not json"), "output-unparsed"],
  ["a listed project has no id", ok([{ name: "no id" }]), "output-unparsed"],
  ["a listed id is not a plain identifier", ok([{ id: "x; rm -rf /" }]), "command-refused"],
]) {
  test(`Railway: unknown when ${name}`, async () => {
    const { report, calls } = await inventory(withTable(GONE, [RAILWAY_LIST_ARGV, result]));
    for (const id of ["railway-services", "railway-volumes", "railway-backups"]) {
      assert.equal(row(report, id).status, "unknown", id);
      assert.equal(row(report, id).reason, reason, id);
    }
    assert.ok(calls.every(([file, verb]) => !(file === "railway" && verb === "api")));
  });
}

for (const [name, result] of [
  ["the query fails", fail("boom")],
  ["the response carries errors", ok({ errors: [{ message: "denied" }], data: null })],
  ["the project comes back null", ok({ data: { project: null } })],
  ["a connection is missing", ok({ data: { project: { id: "proj-one", services: { edges: [] } } } })],
]) {
  test(`Railway: a project that cannot be read leaves gone out of reach when ${name}`, async () => {
    const { report } = await inventory(
      withTable(GONE, [railwayProjectArgv("proj-one"), result]),
    );
    assert.equal(row(report, "railway-services").status, "unknown");
    assert.equal(row(report, "railway-volumes").status, "unknown");
    assert.equal(row(report, "railway-backups").status, "unknown");
  });
}

// The reply must be about the project that was asked for. Two empty
// connections for some other project say nothing about this one.
for (const [name, result] of [
  ["it names another project", ok(graphql("proj-two", [], []))],
  ["it names no project", ok({ data: { project: { services: { edges: [] }, volumes: { edges: [] } } } })],
  ["its project id is not a string", ok({ data: { project: { id: 5, services: { edges: [] }, volumes: { edges: [] } } } })],
  ["it carries the project at the top level under another id", ok({ project: { id: "proj-two", services: { edges: [] }, volumes: { edges: [] } } })],
]) {
  test(`Railway: a reply that is not about the project asked for is unknown, never gone, when ${name}`, async () => {
    const { report } = await inventory(withTable(GONE, [railwayProjectArgv("proj-one"), result]));
    for (const id of ["railway-services", "railway-volumes", "railway-backups"]) {
      assert.equal(row(report, id).status, "unknown", id);
      assert.equal(row(report, id).reason, "output-unparsed", id);
    }
  });
}

test("Railway: a reply for the right project with two empty connections is gone, and the project id is checked per project", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [RAILWAY_LIST_ARGV, ok([{ id: "proj-one" }, { id: "proj-two" }])],
      [railwayProjectArgv("proj-one"), ok(graphql("proj-one", [], []))],
      // The second project's reply is about the first project, so it is not read.
      [railwayProjectArgv("proj-two"), ok(graphql("proj-one", [], []))],
    ),
  );
  assert.equal(row(report, "railway-services").status, "unknown");
  assert.equal(row(report, "railway-services").reason, "output-unparsed");

  const both = await inventory(
    withTable(
      GONE,
      [RAILWAY_LIST_ARGV, ok([{ id: "proj-one" }, { id: "proj-two" }])],
      [railwayProjectArgv("proj-two"), ok(graphql("proj-two", [], []))],
    ),
  );
  assert.equal(row(both.report, "railway-services").status, "gone");
  assert.deepEqual(row(both.report, "railway-services").counts, { projects: 2, services: 0 });
});

test("Railway: a service found in one project still counts when another project cannot be read", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [RAILWAY_LIST_ARGV, ok([{ id: "proj-one" }, { id: "proj-two" }])],
      [railwayProjectArgv("proj-one"), ok(graphql("proj-one", ["svc-1"], []))],
      [railwayProjectArgv("proj-two"), fail("boom")],
    ),
  );
  const services = row(report, "railway-services");
  assert.equal(services.status, "present");
  assert.deepEqual(services.counts, { projects: 1, services: 1 });
  assert.equal(row(report, "railway-volumes").status, "unknown");
});

test("Railway: the query is a fixed read-only document", () => {
  assert.match(RAILWAY_PROJECT_QUERY, /^query\b/);
  assert.match(RAILWAY_PROJECT_QUERY, /project\(id: \$id\)/);
  assert.match(RAILWAY_PROJECT_QUERY, /services/);
  assert.match(RAILWAY_PROJECT_QUERY, /volumes/);
  assert.doesNotMatch(RAILWAY_PROJECT_QUERY, /mutation|subscription|variables/i);
});

// --- Atlas -----------------------------------------------------------------

test("Atlas: a cluster, including one deleted with retained backups, is present", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [
        ATLAS_PROJECTS_ARGV,
        ok({ results: [{ id: "atlas-one", name: "a", clusterCount: 1 }], totalCount: 1 }),
      ],
      [
        atlasClustersArgv("atlas-one"),
        ok({
          results: [
            { name: "prod", stateName: "IDLE" },
            { name: "old", stateName: "DELETED" },
          ],
          totalCount: 2,
        }),
      ],
    ),
  );
  const atlas = row(report, "atlas-clusters");
  assert.equal(atlas.status, "present");
  assert.deepEqual(atlas.counts, { projects: 1, clusters: 2 });
});

test("Atlas: a project that says it holds a cluster the listing does not show is still present", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      ATLAS_PROJECTS_ARGV,
      ok({ results: [{ id: "atlas-one", name: "a", clusterCount: 1 }], totalCount: 1 }),
    ]),
  );
  const atlas = row(report, "atlas-clusters");
  assert.equal(atlas.status, "present");
  assert.deepEqual(atlas.counts, { projects: 1, clusters: 1 });
});

test("Atlas: no cluster in any project is gone", async () => {
  const { report } = await inventory(GONE);
  const atlas = row(report, "atlas-clusters");
  assert.equal(atlas.status, "gone");
  assert.deepEqual(atlas.counts, { projects: 1, clusters: 0 });
});

for (const [name, table, reason] of [
  ["the atlas command is missing", [[ATLAS_PROJECTS_ARGV, missing()]], "cli-missing"],
  ["the project list is empty", [[ATLAS_PROJECTS_ARGV, ok({ results: [], totalCount: 0 })]], "no-projects-visible"],
  ["the project list is cut short", [[ATLAS_PROJECTS_ARGV, ok({ results: [{ id: "atlas-one", clusterCount: 0 }], totalCount: 2 })]], "listing-incomplete"],
  ["the project list is not the expected shape", [[ATLAS_PROJECTS_ARGV, ok({ results: "nope" })]], "output-unparsed"],
  ["a project has no id", [[ATLAS_PROJECTS_ARGV, ok({ results: [{ name: "x", clusterCount: 0 }], totalCount: 1 })]], "output-unparsed"],
  ["a cluster list fails", [[atlasClustersArgv("atlas-one"), fail("boom")]], "cli-failed"],
  ["a cluster list is cut short", [[atlasClustersArgv("atlas-one"), ok({ results: [], totalCount: 1 })]], "listing-incomplete"],
  ["a cluster list is not JSON", [[atlasClustersArgv("atlas-one"), ok("nope")]], "output-unparsed"],
]) {
  test(`Atlas: unknown when ${name}`, async () => {
    const { report } = await inventory(withTable(GONE, ...table));
    const atlas = row(report, "atlas-clusters");
    assert.equal(atlas.status, "unknown");
    assert.equal(atlas.reason, reason);
  });
}

// A count that is there but odd is not the same as a count that is absent.
for (const [name, totalCount] of [
  ["a string", "1"],
  ["negative", -1],
  ["fractional", 1.5],
  ["null", null],
]) {
  test(`Atlas: a project list whose totalCount is ${name} is unknown, never gone`, async () => {
    const { report } = await inventory(
      withTable(GONE, [ATLAS_PROJECTS_ARGV, ok({ results: [{ id: "atlas-one", clusterCount: 0 }], totalCount })]),
    );
    assert.equal(row(report, "atlas-clusters").status, "unknown");
    assert.equal(row(report, "atlas-clusters").reason, "output-unparsed");
  });

  test(`Atlas: a cluster list whose totalCount is ${name} is unknown, never gone`, async () => {
    const { report } = await inventory(
      withTable(GONE, [atlasClustersArgv("atlas-one"), ok({ results: [], totalCount })]),
    );
    assert.equal(row(report, "atlas-clusters").status, "unknown");
    assert.equal(row(report, "atlas-clusters").reason, "output-unparsed");
  });
}

// Atlas calls totalCount an estimate, so a `next` link outranks it: a page that
// points to another page is cut short whatever its count says. A page whose
// links hold only itself is the last one and stays eligible for gone.
const link = (rel) => ({ href: `https://example.test/api/${rel}`, rel });

test("Atlas: a project page with a next link is cut short even when totalCount says it is complete", async () => {
  const { report, calls } = await inventory(
    withTable(GONE, [
      ATLAS_PROJECTS_ARGV,
      ok({ links: [link("self"), link("next")], results: [{ id: "atlas-one", clusterCount: 0 }], totalCount: 1 }),
    ]),
  );
  assert.equal(row(report, "atlas-clusters").status, "unknown");
  assert.equal(row(report, "atlas-clusters").reason, "listing-incomplete");
  assert.ok(calls.every(([, , , verb]) => verb !== "listClusters"), "no project is read from an unfinished list");
});

test("Atlas: a cluster page with a next link is cut short even when totalCount says it is empty", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      atlasClustersArgv("atlas-one"),
      ok({ links: [link("self"), link("next")], results: [], totalCount: 0 }),
    ]),
  );
  assert.equal(row(report, "atlas-clusters").status, "unknown");
  assert.equal(row(report, "atlas-clusters").reason, "listing-incomplete");
});

test("Atlas: a terminal page that only links to itself is still gone, with or without a previous link", async () => {
  for (const links of [[link("self")], [link("previous"), link("self")], []]) {
    const { report } = await inventory(
      withTable(
        GONE,
        [ATLAS_PROJECTS_ARGV, ok({ links, results: [{ id: "atlas-one", clusterCount: 0 }], totalCount: 1 })],
        [atlasClustersArgv("atlas-one"), ok({ links, results: [], totalCount: 0 })],
      ),
    );
    assert.equal(row(report, "atlas-clusters").status, "gone", JSON.stringify(links));
  }
});

for (const [name, links] of [
  ["not a list", "next"],
  ["null", null],
  ["a list with an entry that is not an object", [link("self"), "next"]],
]) {
  test(`Atlas: a page whose links are ${name} is unknown, never gone`, async () => {
    const { report } = await inventory(
      withTable(GONE, [
        ATLAS_PROJECTS_ARGV,
        ok({ links, results: [{ id: "atlas-one", clusterCount: 0 }], totalCount: 1 }),
      ]),
    );
    assert.equal(row(report, "atlas-clusters").status, "unknown");
    assert.equal(row(report, "atlas-clusters").reason, "output-unparsed");
  });
}

test("Atlas: a list with no totalCount is complete only when its page is not full", async () => {
  const short = await inventory(
    withTable(
      GONE,
      [ATLAS_PROJECTS_ARGV, ok({ results: [{ id: "atlas-one", clusterCount: 0 }] })],
      [atlasClustersArgv("atlas-one"), ok({ results: [] })],
    ),
  );
  assert.equal(row(short.report, "atlas-clusters").status, "gone");

  const fullPage = Array.from({ length: 500 }, (_, index) => ({ id: `atlas-${index}`, clusterCount: 0 }));
  const cut = await inventory(withTable(GONE, [ATLAS_PROJECTS_ARGV, ok({ results: fullPage })]));
  assert.equal(row(cut.report, "atlas-clusters").status, "unknown");
  assert.equal(row(cut.report, "atlas-clusters").reason, "listing-incomplete");
});

test("Atlas: absence is believed when every expected project is visible, extra projects included", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [
        ATLAS_PROJECTS_ARGV,
        ok({
          results: [
            { id: "atlas-one", clusterCount: 0 },
            { id: "atlas-two", clusterCount: 0 },
          ],
          totalCount: 2,
        }),
      ],
      [atlasClustersArgv("atlas-two"), ok({ results: [], totalCount: 0 })],
    ),
  );
  assert.equal(row(report, "atlas-clusters").status, "gone");
  assert.deepEqual(row(report, "atlas-clusters").counts, { projects: 2, clusters: 0 });
});

for (const [name, atlas, reason] of [
  ["no project ids were named", undefined, "scope-not-set"],
  ["the named list is empty", { expectedProjectIds: [] }, "scope-not-set"],
  ["a named id is not a string", { expectedProjectIds: ["atlas-one", 5] }, "scope-not-set"],
  ["the named ids are not a list", { expectedProjectIds: "atlas-one" }, "scope-not-set"],
  ["one named project is not visible", { expectedProjectIds: ["atlas-one", "atlas-elsewhere"] }, "scope-project-missing"],
  ["only an unrelated project is visible", { expectedProjectIds: ["atlas-elsewhere"] }, "scope-project-missing"],
]) {
  test(`Atlas: an empty reading is unknown, not gone, when ${name}`, async () => {
    const { report } = await inventory(GONE, { config: { ...CONFIG, atlas } });
    assert.equal(row(report, "atlas-clusters").status, "unknown");
    assert.equal(row(report, "atlas-clusters").reason, reason);
  });
}

test("Atlas: a cluster that is found is present even when no project ids were named", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      ATLAS_PROJECTS_ARGV,
      ok({ results: [{ id: "atlas-one", name: "a", clusterCount: 1 }], totalCount: 1 }),
    ]),
    { config: { ...CONFIG, atlas: undefined } },
  );
  assert.equal(row(report, "atlas-clusters").status, "present");
});

// --- Depot -----------------------------------------------------------------

test("Depot: finished drill runs with no artifact are gone", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [
        DEPOT_RUNS_ARGV,
        ok([
          drillRun("run-1", "wf-1", "finished", "2026-12-08T05:00:03Z"),
          drillRun("run-0", "wf-0", "failed", "2026-12-01T05:00:07Z"),
        ]),
      ],
      [depotArtifactsArgv("run-0", "wf-0"), ok({ artifacts: [] })],
    ),
  );
  const depot = row(report, "depot-restore-drill");
  assert.equal(depot.status, "gone");
  assert.deepEqual(depot.counts, { runs: 2, active: 0, artifacts: 0 });
  assert.equal(depot.newest, "2026-12-08T05:00:03.000Z");
  assert.equal(depot.oldest, "2026-12-01T05:00:07.000Z");
});

test("Depot: a drill run still queued or running holds a live restore, so it is present", async () => {
  for (const status of ["queued", "running"]) {
    const { report } = await inventory(
      withTable(GONE, [DEPOT_RUNS_ARGV, ok([drillRun("run-1", "wf-1", status)])]),
    );
    const depot = row(report, "depot-restore-drill");
    assert.equal(depot.status, "present", status);
    assert.deepEqual(depot.counts, { runs: 1, active: 1, artifacts: 0 }, status);
  }
});

test("Depot: an artifact on a drill run is present, with its size", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      depotArtifactsArgv("run-1", "wf-1"),
      ok({ artifacts: [artifact("art-1", "run-1", 1000), artifact("art-2", "run-1", 234)] }),
    ]),
  );
  const depot = row(report, "depot-restore-drill");
  assert.equal(depot.status, "present");
  assert.deepEqual(depot.counts, { runs: 1, active: 0, artifacts: 2 });
  assert.equal(depot.bytes, 1234);
});

test("Depot: runs of other workflows are ignored, even if the name filter lets them through", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      DEPOT_RUNS_ARGV,
      ok([drillRun("run-9", "wf-9", "running", "2026-12-12T01:00:00Z", ".depot/workflows/ci.yml")]),
    ]),
  );
  const depot = row(report, "depot-restore-drill");
  assert.equal(depot.status, "gone");
  assert.deepEqual(depot.counts, { runs: 0, active: 0, artifacts: 0 });
});

test("Depot: a failed artifact listing is unknown unless another run already shows a copy", async () => {
  const two = ok([drillRun("run-1", "wf-1", "finished"), drillRun("run-2", "wf-2", "finished")]);
  const unreadable = await inventory(
    withTable(GONE, [DEPOT_RUNS_ARGV, two], [depotArtifactsArgv("run-2", "wf-2"), fail("boom")]),
  );
  assert.equal(row(unreadable.report, "depot-restore-drill").status, "unknown");
  assert.equal(row(unreadable.report, "depot-restore-drill").reason, "cli-failed");

  const found = await inventory(
    withTable(
      GONE,
      [DEPOT_RUNS_ARGV, two],
      [depotArtifactsArgv("run-1", "wf-1"), ok({ artifacts: [artifact("art-1", "run-1", 5)] })],
      [depotArtifactsArgv("run-2", "wf-2"), fail("boom")],
    ),
  );
  assert.equal(row(found.report, "depot-restore-drill").status, "present");
});

for (const [name, result, reason] of [
  ["the depot command is missing", missing(), "cli-missing"],
  ["the run list fails", fail("not logged in"), "cli-failed"],
  ["the run list is not JSON", ok("nope"), "output-unparsed"],
  ["a run has a status the CLI does not document", ok([drillRun("run-1", "wf-1", "paused")]), "output-unparsed"],
  ["a run has no id", ok([{ ...drillRun("run-1", "wf-1", "finished"), run_id: undefined }]), "output-unparsed"],
]) {
  test(`Depot: unknown when ${name}`, async () => {
    const { report } = await inventory(withTable(GONE, [DEPOT_RUNS_ARGV, result]));
    const depot = row(report, "depot-restore-drill");
    assert.equal(depot.status, "unknown");
    assert.equal(depot.reason, reason);
  });
}

// A run entry that cannot say which workflow it belongs to could be a drill run.
for (const [name, entry] of [
  ["nothing in it", {}],
  ["no workflow_path", { ...drillRun("run-1", "wf-1", "finished"), workflow_path: undefined }],
  ["an empty workflow_path", drillRun("run-1", "wf-1", "finished", undefined, "")],
  ["a workflow_path that is not a string", drillRun("run-1", "wf-1", "finished", undefined, 5)],
]) {
  test(`Depot: a run entry with ${name} is unknown, never gone`, async () => {
    const { report } = await inventory(withTable(GONE, [DEPOT_RUNS_ARGV, ok([entry])]));
    const depot = row(report, "depot-restore-drill");
    assert.equal(depot.status, "unknown");
    assert.equal(depot.reason, "output-unparsed");
  });
}

test("Depot: one run entry with no workflow_path spoils a list that is otherwise only other workflows", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      DEPOT_RUNS_ARGV,
      ok([drillRun("run-9", "wf-9", "finished", "2026-12-10T05:00:00Z", ".depot/workflows/ci.yml"), {}]),
    ]),
  );
  assert.equal(row(report, "depot-restore-drill").status, "unknown");
  assert.equal(row(report, "depot-restore-drill").reason, "output-unparsed");
});

// A login in some other organization lists no run at all, the same as an
// organization that never ran the drill. So the operator names the organization,
// it goes into both commands, and without it no Depot command runs.
test("Depot: the organization and the repository are in the run list command, and the organization is in the artifact command", async () => {
  const { calls } = await inventory(GONE);
  const depot = calls.filter(([file]) => file === "depot");
  assert.deepEqual(depot, [DEPOT_RUNS_ARGV, depotArtifactsArgv("run-1", "wf-1")]);
  assert.deepEqual(depot[0].slice(4, 8), ["--org", DEPOT_ORG, "--repo", DEPOT_REPO]);
  assert.deepEqual(depot[1].slice(7, 9), ["--org", DEPOT_ORG]);
});

for (const [name, depotConfig] of [
  ["no depot setting at all", undefined],
  ["an empty organization", { orgId: "" }],
  ["an organization that is not a string", { orgId: 5 }],
  ["no organization key", {}],
]) {
  test(`Depot: unknown, and no depot command runs, with ${name}`, async () => {
    const { report, calls } = await inventory(GONE, { config: { ...CONFIG, depot: depotConfig } });
    const depot = row(report, "depot-restore-drill");
    assert.equal(depot.status, "unknown");
    assert.equal(depot.reason, "scope-not-set");
    assert.ok(calls.every(([file]) => file !== "depot"));
    // The other copies are not held up by it.
    assert.equal(row(report, "railway-services").status, "gone");
  });
}

test("Depot: an organization that is not a plain id is refused by the guard before any depot command runs", async () => {
  for (const orgId of ["org; rm -rf /", "--token", "-x", "org with spaces", "org/other"]) {
    const { report, calls } = await inventory(GONE, { config: { ...CONFIG, depot: { orgId } } });
    const depot = row(report, "depot-restore-drill");
    assert.equal(depot.status, "unknown", orgId);
    assert.equal(depot.reason, "command-refused", orgId);
    assert.ok(calls.every(([file]) => file !== "depot"), orgId);
  }
});

// The command already asks for one repository. An entry from another one means
// the filter did not do what was asked, and a running job there must not make
// this repository's drill read as present.
for (const [name, entry] of [
  ["another repository", { ...drillRun("run-9", "wf-9", "running"), repo: "someone-else/other-repo" }],
  ["a repository that only ends the same", { ...drillRun("run-9", "wf-9", "running"), repo: `x-${DEPOT_REPO}` }],
  ["a bare repository name", { ...drillRun("run-9", "wf-9", "running"), repo: DEPOT_REPO.split("/")[1] }],
  ["no repo field", { ...drillRun("run-9", "wf-9", "running"), repo: undefined }],
  ["an empty repo field", { ...drillRun("run-9", "wf-9", "running"), repo: "" }],
  ["a repo field that is not a string", { ...drillRun("run-9", "wf-9", "running"), repo: 5 }],
]) {
  test(`Depot: a run from ${name} is unknown, never counted and never gone`, async () => {
    const { report } = await inventory(withTable(GONE, [DEPOT_RUNS_ARGV, ok([entry])]));
    const depot = row(report, "depot-restore-drill");
    assert.equal(depot.status, "unknown");
    assert.equal(depot.reason, "output-unparsed");
  });
}

test("Depot: a repository written in another letter case is the same repository", async () => {
  const { report } = await inventory(
    withTable(GONE, [DEPOT_RUNS_ARGV, ok([{ ...drillRun("run-1", "wf-1", "finished"), repo: DEPOT_REPO.toUpperCase() }])]),
  );
  assert.equal(row(report, "depot-restore-drill").status, "gone");
  assert.deepEqual(row(report, "depot-restore-drill").counts, { runs: 1, active: 0, artifacts: 0 });
});

const depotRunsAt = (count, firstMinute = 0) =>
  Array.from({ length: count }, (_, index) =>
    drillRun(
      `run-${index}`,
      `wf-${index}`,
      "finished",
      new Date(Date.UTC(2026, 9, 1, 5, firstMinute + index)).toISOString(),
    ),
  );
const noArtifacts = (runs) =>
  runs.map((entry) => [depotArtifactsArgv(entry.run_id, entry.workflow_id), ok({ artifacts: [] })]);
const artifactCalls = (calls) => calls.filter(([file, , verb]) => file === "depot" && verb === "artifacts");

test("Depot: a full page of 200 entries may hide older drill runs, even when few are drill runs and all are checked", async () => {
  const drills = depotRunsAt(30);
  const others = Array.from({ length: 170 }, (_, index) =>
    drillRun(`other-${index}`, `wf-other-${index}`, "finished", "2026-11-20T05:00:00Z", ".depot/workflows/ci.yml"),
  );
  const full = [...others, ...drills];
  assert.equal(full.length, 200);
  const cut = await inventory(withTable(GONE, [DEPOT_RUNS_ARGV, ok(full)], ...noArtifacts(drills)));
  const depot = row(cut.report, "depot-restore-drill");
  assert.equal(depot.status, "unknown");
  assert.equal(depot.reason, "listing-incomplete");
  // Every drill run was checked, so the full page alone made the answer unknown.
  assert.equal(artifactCalls(cut.calls).length, 30);

  // One entry fewer and the page is not full: the same runs now read as gone.
  const room = await inventory(withTable(GONE, [DEPOT_RUNS_ARGV, ok(full.slice(1))], ...noArtifacts(drills)));
  assert.equal(row(room.report, "depot-restore-drill").status, "gone");
});

test("Depot: more drill runs than the check cap leaves older runs unchecked, so it is unknown", async () => {
  const runs = depotRunsAt(70);
  const capped = await inventory(withTable(GONE, [DEPOT_RUNS_ARGV, ok(runs)], ...noArtifacts(runs)));
  const depot = row(capped.report, "depot-restore-drill");
  assert.equal(depot.status, "unknown");
  assert.equal(depot.reason, "listing-incomplete");
  // The cap keeps the number of commands bounded, and the newest runs come first.
  const asked = artifactCalls(capped.calls);
  assert.equal(asked.length, 60);
  assert.ok(asked.some(([, , , , runId]) => runId === "run-69"));
  assert.ok(asked.every(([, , , , runId]) => runId !== "run-0"));

  // Exactly the cap is fully checked, so nothing is hidden.
  const exact = depotRunsAt(60);
  const whole = await inventory(withTable(GONE, [DEPOT_RUNS_ARGV, ok(exact)], ...noArtifacts(exact)));
  assert.equal(row(whole.report, "depot-restore-drill").status, "gone");
});

// --- Team machines ---------------------------------------------------------

test("team machines: no attestation file is unknown", async () => {
  const { report } = await inventory(GONE, { holders: null });
  const team = row(report, "team-machines");
  assert.equal(team.status, "unknown");
  assert.equal(team.reason, "no-attestations");
});

test("team machines: every holder confirmed gone, with a date, is gone", async () => {
  const { report } = await inventory(GONE, { holders: GONE_HOLDERS });
  const team = row(report, "team-machines");
  assert.equal(team.status, "gone");
  assert.deepEqual(team.counts, { holders: 2, confirmed_gone: 2, still_hold: 0 });
  assert.equal(team.newest, "2026-12-11T09:30:00.000Z");
});

test("team machines: one holder who still has a copy makes it present", async () => {
  const { report } = await inventory(GONE, {
    holders: {
      holders: [
        ...GONE_HOLDERS.holders,
        { role: "holder-c", status: "present", confirmed_at: "2026-12-11T12:00:00Z" },
      ],
    },
  });
  const team = row(report, "team-machines");
  assert.equal(team.status, "present");
  assert.deepEqual(team.counts, { holders: 3, confirmed_gone: 2, still_hold: 1 });
});

// A confirmation counts only from an entry that names its holder with a role no
// other entry uses. Otherwise one anonymous entry could stand in for everyone.
const CONFIRMED = "2026-12-10T03:00:00Z";
for (const [name, holders] of [
  ["no role", { holders: [{ status: "gone", confirmed_at: CONFIRMED }] }],
  ["an empty role", { holders: [{ role: "", status: "gone", confirmed_at: CONFIRMED }] }],
  ["a role of only spaces", { holders: [{ role: "   ", status: "gone", confirmed_at: CONFIRMED }] }],
  ["a role that is not a string", { holders: [{ role: 5, status: "gone", confirmed_at: CONFIRMED }] }],
  [
    "a role another entry already uses",
    {
      holders: [
        { role: "holder-a", status: "gone", confirmed_at: CONFIRMED },
        { role: "holder-a", status: "gone", confirmed_at: CONFIRMED },
      ],
    },
  ],
  [
    "a role another entry uses in other letters",
    {
      holders: [
        { role: "Holder-A", status: "gone", confirmed_at: CONFIRMED },
        { role: " holder-a ", status: "gone", confirmed_at: CONFIRMED },
      ],
    },
  ],
  [
    "one named confirmation and one without a role",
    {
      holders: [
        { role: "holder-a", status: "gone", confirmed_at: CONFIRMED },
        { status: "gone", confirmed_at: CONFIRMED },
      ],
    },
  ],
]) {
  test(`team machines: a confirmation with ${name} is not counted, so the row is unknown`, async () => {
    const { report } = await inventory(GONE, { holders });
    const team = row(report, "team-machines");
    assert.equal(team.status, "unknown");
    assert.equal(team.reason, "holders-file-invalid");
    assert.ok(team.counts.confirmed_gone < team.counts.holders);
  });
}

test("team machines: a holder who still has a copy is present even when the entry names no role", async () => {
  const { report } = await inventory(GONE, {
    holders: { holders: [{ status: "gone", confirmed_at: CONFIRMED }, { status: "present" }] },
  });
  assert.equal(row(report, "team-machines").status, "present");
});

test("team machines: roles that differ are each counted, in any letter case", async () => {
  const { report } = await inventory(GONE, {
    holders: {
      holders: [
        { role: "Holder-A", status: "gone", confirmed_at: CONFIRMED },
        { role: "holder-b", status: "gone", confirmed_at: CONFIRMED },
      ],
    },
  });
  assert.equal(row(report, "team-machines").status, "gone");
  assert.deepEqual(row(report, "team-machines").counts, { holders: 2, confirmed_gone: 2, still_hold: 0 });
});

for (const [name, holders, reason] of [
  ["an empty holder list", { holders: [] }, "no-attestations"],
  ["a holder with no date", { holders: [{ role: "a", status: "gone" }] }, "holder-not-confirmed"],
  ["a holder who has not answered", { holders: [{ role: "a", status: "unknown" }] }, "holder-not-confirmed"],
  ["a file of the wrong shape", { holders: "nope" }, "holders-file-invalid"],
  ["a holder with an unknown status", { holders: [{ role: "a", status: "maybe", confirmed_at: "2026-12-10T03:00:00Z" }] }, "holders-file-invalid"],
  ["a date that is not a date", { holders: [{ role: "a", status: "gone", confirmed_at: "soon" }] }, "holders-file-invalid"],
]) {
  test(`team machines: unknown for ${name}`, async () => {
    const { report } = await inventory(GONE, { holders });
    const team = row(report, "team-machines");
    assert.equal(team.status, "unknown");
    assert.equal(team.reason, reason);
  });
}

// --- verdict, exit code and output ----------------------------------------

test("verdict: every copy gone is all-gone with exit code 0", async () => {
  const { report } = await inventory(GONE, { holders: GONE_HOLDERS });
  assert.equal(report.verdict, "all-gone");
  assert.equal(report.exit_code, 0);
  assert.deepEqual(report.summary, { present: 0, gone: 9, unknown: 0 });
});

test("verdict: one copy that is unknown keeps the verdict at incomplete, exit code 2", async () => {
  const { report } = await inventory(GONE, { holders: null });
  assert.equal(report.verdict, "incomplete");
  assert.equal(report.exit_code, 2);
  assert.deepEqual(report.summary, { present: 0, gone: 8, unknown: 1 });
});

test("verdict: a copy that is present wins over unknown, exit code 1", async () => {
  const { report } = await inventory(
    withTable(GONE, [DEPOT_RUNS_ARGV, ok([drillRun("run-1", "wf-1", "running")])]),
    { holders: null },
  );
  assert.equal(report.verdict, "not-gone");
  assert.equal(report.exit_code, 1);
  assert.deepEqual(report.summary, { present: 1, gone: 7, unknown: 1 });
});

test("the report holds only counts, sizes, dates and fixed words", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [R2_ARGV, ok(listing([object("mongo/railway-2026-12-09T170003Z.archive.gz", 10)]))],
      [railwayProjectArgv("proj-one"), ok(graphql("proj-one", ["svc-1"], ["vol-1"]))],
    ),
    { holders: GONE_HOLDERS },
  );
  const allowed = new Set(["id", "label", "status", "reason", "basis", "counts", "bytes", "oldest", "newest"]);
  for (const copy of report.copies) {
    for (const key of Object.keys(copy)) assert.ok(allowed.has(key), `${copy.id}.${key}`);
    assert.match(copy.status, /^(present|gone|unknown)$/);
    if (copy.reason !== undefined) assert.match(copy.reason, /^[a-z]+(-[a-z]+)*$/);
    for (const value of Object.values(copy.counts)) {
      assert.ok(Number.isInteger(value) && value >= 0, `${copy.id} count`);
    }
    for (const stamp of [copy.oldest, copy.newest]) {
      if (stamp !== undefined) assert.equal(new Date(stamp).toISOString(), stamp);
    }
  }
  assert.equal(report.generated_at, "2026-12-12T15:00:00.000Z");
});

const SENTINEL = "sentinel-do-not-print";

test("ids, error text and holder roles that providers or files carry never reach the output", async () => {
  const { report } = await inventory(
    withTable(
      GONE,
      [R2_ARGV, fail(`An error occurred (AccessDenied) ${SENTINEL}-stderr`, 254)],
      [RAILWAY_LIST_ARGV, ok([{ id: `proj-${SENTINEL}`, name: SENTINEL }])],
      [
        railwayProjectArgv(`proj-${SENTINEL}`),
        ok(graphql(`proj-${SENTINEL}`, [`svc-${SENTINEL}`], [`vol-${SENTINEL}`])),
      ],
      [
        ATLAS_PROJECTS_ARGV,
        ok({ results: [{ id: `atlas-${SENTINEL}`, name: SENTINEL, clusterCount: 0 }], totalCount: 1 }),
      ],
      [atlasClustersArgv(`atlas-${SENTINEL}`), fail(`token ${SENTINEL}`)],
      [DEPOT_RUNS_ARGV, ok([drillRun(`run-${SENTINEL}`, `wf-${SENTINEL}`, "finished")])],
      [
        depotArtifactsArgv(`run-${SENTINEL}`, `wf-${SENTINEL}`),
        ok({ artifacts: [artifact(`art-${SENTINEL}`, `run-${SENTINEL}`, 7)] }),
      ],
    ),
    {
      holders: {
        holders: [{ role: `role-${SENTINEL}`, status: "gone", confirmed_at: "2026-12-10T03:00:00Z" }],
      },
    },
  );
  // The scenario must have used the planted values, or the check below proves nothing.
  assert.equal(row(report, "railway-services").status, "present");
  assert.equal(row(report, "r2-archives").reason, "credentials-rejected");
  assert.equal(row(report, "atlas-clusters").reason, "cli-failed");
  assert.equal(row(report, "depot-restore-drill").status, "present");
  assert.equal(row(report, "team-machines").status, "gone");
  for (const text of [formatText(report), formatJson(report)]) {
    assert.ok(!text.includes(SENTINEL), text);
  }
});

test("the account and bucket names never reach the output", async () => {
  const seen = [];
  const report = await runInventory({
    exec: async (file, args) => {
      seen.push([file, ...args]);
      return fail(`${SENTINEL}-stderr`);
    },
    config: { r2: { accountId: `acct-${SENTINEL}`, bucket: `bucket-${SENTINEL}` } },
    holders: null,
    now: NOW,
  });
  const aws = seen.find(([file]) => file === "aws");
  assert.ok(aws.includes(`bucket-${SENTINEL}`), "the configured bucket reached the command");
  for (const text of [formatText(report), formatJson(report)]) {
    assert.ok(!text.includes(SENTINEL), text);
  }
});

test("formatText prints one line per copy and a verdict line", async () => {
  const { report } = await inventory(
    withTable(GONE, [
      R2_ARGV,
      ok(listing([object("mongo/railway-2026-12-09T170003Z.archive.gz", 1500, "2026-12-09T17:09:10.000Z")])),
    ]),
    { holders: GONE_HOLDERS },
  );
  const lines = formatText(report).trimEnd().split("\n");
  for (const id of COPY_IDS) {
    assert.equal(lines.filter((line) => line.split(/\s+/)[0] === id).length, 1, id);
  }
  const archives = lines.find((line) => line.startsWith("r2-archives"));
  assert.match(archives, /\bpresent\b/);
  assert.match(archives, /archives=1/);
  assert.match(archives, /bytes=1500/);
  assert.match(archives, /newest=2026-12-09T17:09:10\.000Z/);
  assert.match(lines.at(-1), /^Verdict: not-gone \(present=1, gone=8, unknown=0\)$/);
});

test("formatJson is the report, with a schema version", async () => {
  const { report } = await inventory(GONE, { holders: GONE_HOLDERS });
  const parsed = JSON.parse(formatJson(report));
  assert.equal(parsed.schema_version, 1);
  assert.deepEqual(parsed, JSON.parse(JSON.stringify(report)));
  assert.equal(parsed.verdict, "all-gone");
});

// --- the read-only guard ---------------------------------------------------

test("every command the probes run passes the read-only guard", async () => {
  const { calls } = await inventory(GONE, { holders: GONE_HOLDERS });
  for (const [file, ...args] of calls) assertReadOnly(file, args);
  assert.ok(calls.length >= 8);
  assert.ok(calls.some((argv) => argv[2] === "list-multipart-uploads"));
});

// The two aws shapes are pinned to one prefix each, to the single-page form and
// to an R2 endpoint, so a loosened shape shows up here.
const R2_TAIL = ["--endpoint-url", `https://${ACCOUNT}.r2.cloudflarestorage.com`, "--region", "auto", "--output", "json"];
for (const [name, argv] of [
  ["list-objects-v2 under another prefix", ["aws", "s3api", "list-objects-v2", "--bucket", BUCKET, "--prefix", "", ...R2_TAIL, "--no-paginate"]],
  ["list-objects-v2 under the incoming prefix", ["aws", "s3api", "list-objects-v2", "--bucket", BUCKET, "--prefix", "mongo/.incoming/", ...R2_TAIL, "--no-paginate"]],
  ["list-objects-v2 without --no-paginate", ["aws", "s3api", "list-objects-v2", "--bucket", BUCKET, "--prefix", "mongo/", ...R2_TAIL]],
  ["list-objects-v2 with an extra argument", [...R2_ARGV, "--delimiter", "/"]],
  ["list-objects-v2 against another endpoint", ["aws", "s3api", "list-objects-v2", "--bucket", BUCKET, "--prefix", "mongo/", "--endpoint-url", "https://example.com", "--region", "auto", "--output", "json", "--no-paginate"]],
  ["list-multipart-uploads under the mongo prefix", ["aws", "s3api", "list-multipart-uploads", "--bucket", BUCKET, "--prefix", "mongo/", ...R2_TAIL, "--no-paginate"]],
  ["list-multipart-uploads under no prefix", ["aws", "s3api", "list-multipart-uploads", "--bucket", BUCKET, "--prefix", "", ...R2_TAIL, "--no-paginate"]],
  ["list-multipart-uploads without --no-paginate", ["aws", "s3api", "list-multipart-uploads", "--bucket", BUCKET, "--prefix", "mongo/.incoming/", ...R2_TAIL]],
  ["list-multipart-uploads with an extra argument", [...R2_UPLOADS_ARGV, "--max-items", "1"]],
  ["depot workflow list without an organization", ["depot", "ci", "workflow", "list", "--repo", DEPOT_REPO, "--name", "Mongo Restore Drill", "-n", "200", "--output", "json"]],
  ["depot workflow list without a repository", ["depot", "ci", "workflow", "list", "--org", DEPOT_ORG, "--name", "Mongo Restore Drill", "-n", "200", "--output", "json"]],
  ["depot workflow list for another repository", ["depot", "ci", "workflow", "list", "--org", DEPOT_ORG, "--repo", "someone-else/other-repo", "--name", "Mongo Restore Drill", "-n", "200", "--output", "json"]],
  ["depot workflow list with an organization that is not a plain id", ["depot", "ci", "workflow", "list", "--org", "--token", "--repo", DEPOT_REPO, "--name", "Mongo Restore Drill", "-n", "200", "--output", "json"]],
  ["depot workflow list with an extra argument", [...DEPOT_RUNS_ARGV, "--status", "running"]],
  ["depot workflow list with a token", [...DEPOT_RUNS_ARGV, "--token", "x"]],
  ["depot artifacts list without an organization", ["depot", "ci", "artifacts", "list", "run-1", "--workflow", "wf-1", "--output", "json"]],
  ["depot artifacts list with an extra argument", [...depotArtifactsArgv("run-1", "wf-1"), "--job", "job-1"]],
  ["abort-multipart-upload", ["aws", "s3api", "abort-multipart-upload", "--bucket", BUCKET, "--key", "mongo/.incoming/a", "--upload-id", "u1"]],
  ["list-parts", ["aws", "s3api", "list-parts", "--bucket", BUCKET, "--key", "mongo/.incoming/a", "--upload-id", "u1"]],
  ["create-multipart-upload", ["aws", "s3api", "create-multipart-upload", "--bucket", BUCKET, "--key", "mongo/.incoming/a"]],
]) {
  test(`read-only guard refuses: ${name}`, () => {
    assert.throws(() => assertReadOnly(argv[0], argv.slice(1)), /refused/);
  });
}

for (const argv of [
  ["railway", "volume", "delete", "--volume", "vol-1", "--yes"],
  ["railway", "service", "delete", "--service", "svc-1", "--yes"],
  ["railway", "delete"],
  ["railway", "variables", "--json"],
  ["railway", "api", 'mutation { serviceDelete(id: "x") }', "--raw-var", "id=proj-one", "--compact"],
  ["railway", "api", RAILWAY_PROJECT_QUERY, "--file", "doc.graphql"],
  ["railway", "api", "query { me { id } }", "--raw-var", "id=proj-one", "--compact"],
  ["aws", "s3", "rm", "s3://bucket/mongo/x"],
  ["aws", "s3api", "delete-object", "--bucket", "b", "--key", "k"],
  ["aws", "s3api", "get-object", "--bucket", "b", "--key", "k", "out"],
  ["atlas", "clusters", "delete", "name"],
  ["atlas", "api", "clusters", "deleteCluster", "--groupId", "g", "--clusterName", "c"],
  ["depot", "ci", "artifacts", "download", "art-1"],
  ["depot", "ci", "cancel", "run-1"],
  ["rm", "-rf", "/"],
  ["sh", "-c", "echo hi"],
]) {
  test(`read-only guard refuses: ${argv.slice(0, 4).join(" ")}`, () => {
    assert.throws(() => assertReadOnly(argv[0], argv.slice(1)), /refused/);
  });
}

test("the script opens no connection itself and starts no shell", () => {
  const source = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(source, /node:(net|http|https|http2|tls|dns|dgram)/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /shell\s*:\s*true/);
  assert.doesNotMatch(source, /\b(execSync|execFileSync|spawnSync|spawn|fork)\s*\(/);
  const imports = [...source.matchAll(/^import[\s\S]*?from\s+"([^"]+)";/gm)].map((m) => m[1]);
  assert.deepEqual(
    imports.filter((name) => !["node:child_process", "node:fs", "node:url"].includes(name)),
    [],
  );
});

// --- the command line ------------------------------------------------------

test("parseArgs needs exactly one of --live and --fixtures", () => {
  assert.deepEqual(parseArgs(["--fixtures", "f.json"]), {
    mode: "fixtures",
    fixtures: "f.json",
    holders: null,
    json: false,
  });
  assert.deepEqual(parseArgs(["--live", "--json", "--holders", "h.json"]), {
    mode: "live",
    fixtures: null,
    holders: "h.json",
    json: true,
  });
  for (const bad of [
    [],
    ["--json"],
    ["--live", "--fixtures", "f.json"],
    ["--fixtures"],
    ["--holders"],
    ["--live", "--nope"],
    ["extra"],
  ]) {
    assert.throws(() => parseArgs(bad), (error) => error.code === "EUSAGE", JSON.stringify(bad));
  }
});

function writeFixture(directory, table, extra = {}) {
  const path = join(directory, "recorded.json");
  writeFileSync(
    path,
    JSON.stringify({
      now: NOW.toISOString(),
      r2: { account_id: ACCOUNT, bucket: BUCKET },
      railway_projects: ["proj-one"],
      atlas_projects: ["atlas-one"],
      depot_org: DEPOT_ORG,
      calls: table.map(([argv, result]) => ({ argv, ...result })),
      ...extra,
    }),
  );
  return path;
}

test("main in fixtures mode reads recorded output, prints each copy and returns the verdict", async () => {
  const directory = mkdtempSync(join(tmpdir(), "copies-inventory-"));
  const fixture = writeFixture(
    directory,
    withTable(GONE, [
      R2_ARGV,
      ok(listing([object("mongo/railway-2026-12-09T170003Z.archive.gz", 1500, "2026-12-09T17:09:10.000Z")])),
    ]),
  );
  const holders = join(directory, "holders.json");
  writeFileSync(holders, JSON.stringify(GONE_HOLDERS));
  const out = [];
  const err = [];
  const code = await main(["--fixtures", fixture, "--holders", holders], {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    exec: async () => {
      throw new Error("fixtures mode must not use the live exec");
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(err, []);
  const text = out.join("");
  assert.match(text, /^Copies inventory \(fixtures\) at 2026-12-12T15:00:00\.000Z/m);
  assert.match(text, /^r2-archives\s+present\b/m);
  assert.match(text, /^railway-services\s+gone\b/m);
  assert.match(text, /^team-machines\s+gone\b/m);
  assert.match(text, /^Verdict: not-gone/m);
});

test("main in fixtures mode marks a command the recording does not hold as unknown", async () => {
  const directory = mkdtempSync(join(tmpdir(), "copies-inventory-"));
  const fixture = writeFixture(
    directory,
    GONE.filter(([argv]) => argv[0] !== "atlas"),
  );
  const out = [];
  const code = await main(["--fixtures", fixture, "--json"], {
    out: (text) => out.push(text),
    err: () => {},
  });
  assert.equal(code, 2);
  const report = JSON.parse(out.join(""));
  assert.equal(row(report, "atlas-clusters").status, "unknown");
  assert.equal(row(report, "atlas-clusters").reason, "cli-missing");
  assert.equal(row(report, "r2-archives").status, "gone");
});

test("main in fixtures mode leaves Railway and Atlas unknown when the recording names no project ids", async () => {
  const directory = mkdtempSync(join(tmpdir(), "copies-inventory-"));
  const fixture = writeFixture(directory, GONE, { railway_projects: undefined, atlas_projects: "atlas-one" });
  const out = [];
  const code = await main(["--fixtures", fixture, "--json"], { out: (text) => out.push(text), err: () => {} });
  assert.equal(code, 2);
  const report = JSON.parse(out.join(""));
  for (const id of ["railway-services", "railway-volumes", "railway-backups", "atlas-clusters"]) {
    assert.equal(row(report, id).status, "unknown", id);
    assert.equal(row(report, id).reason, "scope-not-set", id);
  }
  assert.equal(row(report, "r2-archives").status, "gone");
});

test("main in fixtures mode leaves the Depot row unknown when the recording names no organization", async () => {
  for (const depot_org of [undefined, "", "   ", 7]) {
    const directory = mkdtempSync(join(tmpdir(), "copies-inventory-"));
    const fixture = writeFixture(directory, GONE, { depot_org });
    const out = [];
    const code = await main(["--fixtures", fixture, "--json"], { out: (text) => out.push(text), err: () => {} });
    assert.equal(code, 2, String(depot_org));
    const report = JSON.parse(out.join(""));
    assert.equal(row(report, "depot-restore-drill").status, "unknown", String(depot_org));
    assert.equal(row(report, "depot-restore-drill").reason, "scope-not-set", String(depot_org));
    assert.equal(row(report, "r2-archives").status, "gone");
  }
});

test("main in fixtures mode trims the recorded Depot organization before it goes into the command", async () => {
  const directory = mkdtempSync(join(tmpdir(), "copies-inventory-"));
  const fixture = writeFixture(directory, GONE, { depot_org: `  ${DEPOT_ORG}  ` });
  const out = [];
  await main(["--fixtures", fixture, "--json"], { out: (text) => out.push(text), err: () => {} });
  assert.equal(row(JSON.parse(out.join("")), "depot-restore-drill").status, "gone");
});

test("main in live mode reads the expected project ids from the environment, trimmed and split on commas", async () => {
  const answers = new Map(GONE.map(([argv, result]) => [JSON.stringify(argv), result]));
  const exec = async (file, args) => answers.get(JSON.stringify([file, ...args])) ?? missing();
  const live = async (extra) => {
    const out = [];
    await main(["--live", "--json"], {
      out: (text) => out.push(text),
      err: () => {},
      exec,
      env: { COPIES_INVENTORY_R2_ACCOUNT_ID: ACCOUNT, COPIES_INVENTORY_R2_BUCKET: BUCKET, ...extra },
    });
    return JSON.parse(out.join(""));
  };

  const named = await live({
    COPIES_INVENTORY_RAILWAY_PROJECT_IDS: " proj-one , ",
    COPIES_INVENTORY_ATLAS_PROJECT_IDS: "atlas-one",
  });
  assert.equal(row(named, "railway-services").status, "gone");
  assert.equal(row(named, "atlas-clusters").status, "gone");

  const unnamed = await live({});
  assert.equal(row(unnamed, "railway-services").reason, "scope-not-set");
  assert.equal(row(unnamed, "atlas-clusters").reason, "scope-not-set");

  const wrong = await live({
    COPIES_INVENTORY_RAILWAY_PROJECT_IDS: "proj-one,proj-elsewhere",
    COPIES_INVENTORY_ATLAS_PROJECT_IDS: "atlas-elsewhere",
  });
  assert.equal(row(wrong, "railway-services").reason, "scope-project-missing");
  assert.equal(row(wrong, "atlas-clusters").reason, "scope-project-missing");
});

test("main in live mode reads the Depot organization from the environment, trimmed, and runs no Depot command without it", async () => {
  const answers = new Map(GONE.map(([argv, result]) => [JSON.stringify(argv), result]));
  const ran = [];
  const exec = async (file, args) => {
    ran.push([file, ...args]);
    return answers.get(JSON.stringify([file, ...args])) ?? missing();
  };
  const live = async (extra) => {
    ran.length = 0;
    const out = [];
    await main(["--live", "--json"], {
      out: (text) => out.push(text),
      err: () => {},
      exec,
      env: { COPIES_INVENTORY_R2_ACCOUNT_ID: ACCOUNT, COPIES_INVENTORY_R2_BUCKET: BUCKET, ...extra },
    });
    return JSON.parse(out.join(""));
  };
  const depotCommands = () => ran.filter(([file]) => file === "depot");

  const named = await live({ COPIES_INVENTORY_DEPOT_ORG_ID: `  ${DEPOT_ORG}  ` });
  assert.equal(row(named, "depot-restore-drill").status, "gone");
  assert.deepEqual(depotCommands()[0], DEPOT_RUNS_ARGV);

  for (const extra of [{}, { COPIES_INVENTORY_DEPOT_ORG_ID: "" }, { COPIES_INVENTORY_DEPOT_ORG_ID: "   " }]) {
    const unnamed = await live(extra);
    assert.equal(row(unnamed, "depot-restore-drill").status, "unknown");
    assert.equal(row(unnamed, "depot-restore-drill").reason, "scope-not-set");
    assert.deepEqual(depotCommands(), []);
  }
});

test("main in live mode reads the bucket from the environment and runs only the guarded commands", async () => {
  const ran = [];
  const exec = async (file, args) => {
    ran.push([file, ...args]);
    return missing();
  };
  const out = [];
  const code = await main(["--live", "--json"], {
    out: (text) => out.push(text),
    err: () => {},
    exec,
    env: {
      COPIES_INVENTORY_R2_ACCOUNT_ID: ACCOUNT,
      COPIES_INVENTORY_R2_BUCKET: BUCKET,
    },
  });
  assert.equal(code, 2);
  // The upload listing goes first: an upload that finishes between the two
  // calls then shows up as an object, never as nothing.
  assert.deepEqual(ran[0], R2_UPLOADS_ARGV);
  for (const [file, ...args] of ran) assertReadOnly(file, args);
  const report = JSON.parse(out.join(""));
  assert.equal(report.mode, "live");
  assert.equal(row(report, "r2-archives").reason, "cli-missing");
});

test("the real script: fixtures run, no vendor command on PATH", () => {
  const directory = mkdtempSync(join(tmpdir(), "copies-inventory-"));
  const emptyPath = mkdtempSync(join(tmpdir(), "copies-inventory-path-"));
  const fixture = writeFixture(
    directory,
    withTable(GONE, [
      R2_ARGV,
      ok(listing([object("mongo/railway-2026-12-09T170003Z.archive.gz", 1500, "2026-12-09T17:09:10.000Z")])),
    ]),
  );
  const run = spawnSync(process.execPath, [SCRIPT, "--fixtures", fixture], {
    encoding: "utf8",
    env: { PATH: emptyPath },
  });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /^r2-archives\s+present\b.*archives=1/m);
  assert.match(run.stdout, /^railway-volumes\s+gone\b/m);
  assert.match(run.stdout, /^team-machines\s+unknown\b.*reason=no-attestations/m);
  assert.match(run.stdout, /^Verdict: not-gone/m);
});

test("the real script: live mode with nothing installed degrades to unknown and exits 2", () => {
  const emptyPath = mkdtempSync(join(tmpdir(), "copies-inventory-path-"));
  const run = spawnSync(process.execPath, [SCRIPT, "--live"], {
    encoding: "utf8",
    env: {
      PATH: emptyPath,
      COPIES_INVENTORY_R2_ACCOUNT_ID: ACCOUNT,
      COPIES_INVENTORY_R2_BUCKET: BUCKET,
    },
  });
  assert.equal(run.status, 2, run.stderr);
  for (const id of COPY_IDS) assert.match(run.stdout, new RegExp(`^${id}\\s+unknown\\b`, "m"), id);
  assert.match(run.stdout, /reason=cli-missing/);
  assert.match(run.stdout, /^Verdict: incomplete/m);
  assert.ok(!run.stdout.includes(BUCKET) && !run.stdout.includes(ACCOUNT));
});

// A fake CLI is a small node script on a private PATH. It answers the exact
// argument lists a recording holds and exits like the real tool would, so the
// live code path runs end to end without touching any provider.
function installFakeClis(table) {
  const bin = mkdtempSync(join(tmpdir(), "copies-inventory-bin-"));
  const recording = join(bin, "recording.json");
  writeFileSync(recording, JSON.stringify(table.map(([argv, result]) => ({ argv, ...result }))));
  const body = [
    `#!${process.execPath}`,
    'const { readFileSync } = require("node:fs");',
    'const { basename } = require("node:path");',
    `const calls = JSON.parse(readFileSync(${JSON.stringify(recording)}, "utf8"));`,
    "const argv = [basename(process.argv[1]), ...process.argv.slice(2)];",
    "function answer() {",
    "  const hit = calls.find((call) => JSON.stringify(call.argv) === JSON.stringify(argv));",
    '  if (!hit) { process.stderr.write("no recording for this command"); process.exit(97); }',
    '  process.stdout.write(hit.stdout || "");',
    '  process.stderr.write(hit.stderr || "");',
    "  process.exit(hit.status || 0);",
    "}",
    "// Like a CLI that asks a question: it answers only once its input has ended.",
    'process.stdin.on("end", answer);',
    "process.stdin.resume();",
    "",
  ].join("\n");
  for (const name of ["aws", "railway", "atlas", "depot"]) writeFileSync(join(bin, name), body, { mode: 0o755 });
  return bin;
}

test("the real script: live mode runs each vendor command with the pinned arguments and maps its exit", () => {
  const bin = installFakeClis([
    [
      R2_ARGV,
      ok(listing([object("mongo/railway-2026-12-09T170003Z.archive.gz", 1500, "2026-12-09T17:09:10.000Z")])),
    ],
    [R2_UPLOADS_ARGV, ok(uploadsReply([upload("mongo/.incoming/railway-2026-12-11T170001Z.archive.gz")]))],
    [RAILWAY_LIST_ARGV, ok([{ id: "proj-one" }])],
    [railwayProjectArgv("proj-one"), ok(graphql("proj-one", [], []))],
    [ATLAS_PROJECTS_ARGV, fail(`token ${SENTINEL}`, 3)],
    [DEPOT_RUNS_ARGV, ok([drillRun("run-1", "wf-1", "finished")])],
    [depotArtifactsArgv("run-1", "wf-1"), ok({ artifacts: [] })],
  ]);
  const run = spawnSync(process.execPath, [SCRIPT, "--live", "--json"], {
    encoding: "utf8",
    timeout: 15_000, // a script that leaves a CLI's input open would wait far longer
    env: {
      PATH: bin,
      COPIES_INVENTORY_R2_ACCOUNT_ID: ACCOUNT,
      COPIES_INVENTORY_R2_BUCKET: BUCKET,
      COPIES_INVENTORY_RAILWAY_PROJECT_IDS: "proj-one",
      COPIES_INVENTORY_DEPOT_ORG_ID: DEPOT_ORG,
    },
  });
  assert.equal(run.status, 1, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.mode, "live");
  assert.equal(row(report, "r2-archives").status, "present");
  assert.equal(row(report, "r2-incoming").status, "present");
  assert.deepEqual(row(report, "r2-incoming").counts, { objects: 0, uploads: 1 });
  assert.equal(row(report, "railway-services").status, "gone");
  assert.equal(row(report, "railway-backups").status, "gone");
  assert.equal(row(report, "atlas-clusters").reason, "cli-failed");
  assert.equal(row(report, "depot-restore-drill").status, "gone");
  assert.ok(!run.stdout.includes(SENTINEL) && !run.stderr.includes(SENTINEL));
});

test("the real script: no mode, or two modes, is a usage error and starts nothing", () => {
  const emptyPath = mkdtempSync(join(tmpdir(), "copies-inventory-path-"));
  for (const args of [[], ["--live", "--fixtures", "x.json"], ["--delete"]]) {
    const run = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      env: { PATH: emptyPath },
    });
    assert.equal(run.status, 64, JSON.stringify(args));
    assert.match(run.stderr, /usage/i);
    assert.equal(run.stdout, "");
  }
});
