#!/usr/bin/env node
// Read-only inventory of every place a copy of the old Mongo data could still
// live (#6443): Railway services, volumes and backups, the R2 `mongo/` prefix,
// Atlas clusters, the Depot restore drill, and throwaway restores on team
// machines. For each copy it reports `present`, `gone` or `unknown`.
//
// Only a listing that succeeded and was well formed can say `gone`. A missing
// CLI, a refused login, an odd answer, a blank answer or a cut-short listing is
// `unknown`, never `gone`, so a wrong login or a typo cannot read as a
// deletion. Railway and Atlas need one thing more: the operator names project
// ids that the login must be able to see, because a login that sees only some
// other project would otherwise read as "nothing here". Depot needs the
// organization id, which goes into the command, because a login in some other
// organization lists nothing either.
//
// Safety design:
// - The script never sees a credential. Each provider is reached through its
//   own CLI (aws, railway, atlas, depot) using the operator's existing login.
//   The script opens no connection of its own and starts no shell.
// - Every command passes `assertReadOnly` first, in fixtures mode as well as
//   live mode. It is a positive allowlist of eight exact argument shapes, all
//   of them listings. Anything else is refused before it can run.
// - The report holds counts, sizes, timestamps and fixed reason codes only.
//   Command output, error text, ids, and bucket and account names are never
//   printed, and holder roles from the attestation file are never printed.
//
// Usage:
//   node scripts/backup/copies-inventory.mjs --fixtures FILE [--holders FILE] [--json]
//   node scripts/backup/copies-inventory.mjs --live [--holders FILE] [--json]
//
// `--live` talks to the real providers. Run it only with the founder's go and
// read-only logins; see scripts/backup/README.md for the environment it reads.
// Exit codes: 0 every copy is gone, 1 a copy is present, 2 incomplete
// (something is unknown), 64 usage.

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PINNED_ARCHIVE_KEY = "mongo/railway-2026-07-28T044029Z.archive.gz";
export const RAILWAY_PROJECT_QUERY =
  "query project($id: String!) { project(id: $id) { id services { edges { node { id } } } volumes { edges { node { id } } } } }";

const DRILL_NAME = "Mongo Restore Drill";
const DRILL_PATH = ".depot/workflows/mongo-restore-drill.yml";
// The repository that owns the drill, in the `owner/name` form `--repo` takes
// and the run list reports. The command names it, and every entry must say it.
export const DEPOT_REPO = "mygogocash/gogocash-monorepo";
const DRILL_STATUSES = new Set(["queued", "running", "finished", "failed", "cancelled"]);
const PAGE_SIZE = "500";
const DEPOT_RUN_LIMIT = 200;
const MAX_ARTIFACT_RUNS = 60;
const EXEC_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const COPIES = [
  ["railway-services", "Railway services"],
  ["railway-volumes", "Railway volumes"],
  ["railway-backups", "Railway volume backups"],
  ["r2-archives", "R2 archives under mongo/"],
  ["r2-incoming", "R2 partial uploads under mongo/.incoming/"],
  ["r2-pinned-archive", "R2 pinned July archive and its checksum"],
  ["atlas-clusters", "Atlas clusters"],
  ["depot-restore-drill", "Depot restore drill runs and artifacts"],
  ["team-machines", "Throwaway restores on team machines"],
];
export const COPY_IDS = Object.freeze(COPIES.map(([id]) => id));
const LABELS = new Map(COPIES);

const R2_IDS = ["r2-archives", "r2-incoming", "r2-pinned-archive"];
const RAILWAY_IDS = ["railway-services", "railway-volumes", "railway-backups"];
const INCOMING_PREFIX = "mongo/.incoming/";

// --- the read-only guard ---------------------------------------------------

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,62}$/;
const R2_ENDPOINT = /^https:\/\/[A-Za-z0-9][A-Za-z0-9-]{0,63}\.r2\.cloudflarestorage\.com$/;
const RAILWAY_ID_VAR = /^id=[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

// A string must match exactly; a RegExp must match that argument. Every
// command the script may run is one of these shapes, and every shape lists.
const ALLOWED = [
  // R2: list the keys under mongo/, then the unfinished multipart uploads
  // under mongo/.incoming/ (the backup streams its dump as one, and an upload
  // that never finished is not an object, so a key listing cannot show it).
  // `--no-paginate` prints the raw reply of one call, which always says
  // whether the listing was cut short, even when nothing is listed.
  [
    ...["aws", "s3api", "list-objects-v2", "--bucket", BUCKET, "--prefix", "mongo/"],
    ...["--endpoint-url", R2_ENDPOINT, "--region", "auto", "--output", "json", "--no-paginate"],
  ],
  [
    ...["aws", "s3api", "list-multipart-uploads", "--bucket", BUCKET, "--prefix", INCOMING_PREFIX],
    ...["--endpoint-url", R2_ENDPOINT, "--region", "auto", "--output", "json", "--no-paginate"],
  ],
  // Railway: the project list, then one project's services and volumes
  ["railway", "list", "--json"],
  ["railway", "api", RAILWAY_PROJECT_QUERY, "--raw-var", RAILWAY_ID_VAR, "--compact"],
  // Atlas: the projects, then one project's clusters
  ["atlas", "api", "projects", "listGroups", "--itemsPerPage", PAGE_SIZE],
  [
    ...["atlas", "api", "clusters", "listClusters", "--groupId", ID],
    ...["--includeDeletedWithRetainedBackups", "--itemsPerPage", PAGE_SIZE],
  ],
  // Depot: the drill's runs in one organization and repository, then one
  // run's artifact list in that organization
  [
    ...["depot", "ci", "workflow", "list", "--org", ID, "--repo", DEPOT_REPO],
    ...["--name", DRILL_NAME, "-n", String(DEPOT_RUN_LIMIT), "--output", "json"],
  ],
  ["depot", "ci", "artifacts", "list", ID, "--workflow", ID, "--org", ID, "--output", "json"],
];

export function assertReadOnly(file, args) {
  const argv = [file, ...(Array.isArray(args) ? args : [null])];
  const allowed = ALLOWED.some(
    (shape) =>
      shape.length === argv.length &&
      shape.every((part, index) =>
        typeof part === "string" ? part === argv[index] : typeof argv[index] === "string" && part.test(argv[index]),
      ),
  );
  if (!allowed) {
    const error = new Error(`refused: "${String(file)} ${String(argv[1])}" is not an allowed read-only command`);
    error.code = "EREFUSED";
    throw error;
  }
}

// --- small helpers ---------------------------------------------------------

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isName = (value) => typeof value === "string" && value !== "";

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

// An ISO 8601 timestamp, normalised so that plain string order is time order.
function toIso(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function span(stamps) {
  if (stamps.length === 0) return {};
  const sorted = [...stamps].sort();
  return { oldest: sorted[0], newest: sorted[sorted.length - 1] };
}

function makeRow(id, status, fields = {}) {
  const row = { id, label: LABELS.get(id), status };
  for (const key of ["reason", "basis"]) if (fields[key] !== undefined) row[key] = fields[key];
  row.counts = fields.counts ?? {};
  for (const key of ["bytes", "oldest", "newest"]) if (fields[key] !== undefined) row[key] = fields[key];
  return row;
}

const unknownRows = (ids, reason) => ids.map((id) => makeRow(id, "unknown", { reason }));

// Runs one guarded command and reduces its outcome to the output text or a
// fixed reason code. Error text is read only to pick a code, then dropped.
async function call(run, file, args, kind) {
  let result;
  try {
    result = await run(file, args);
  } catch (error) {
    return { ok: false, reason: error && error.code === "EREFUSED" ? "command-refused" : "probe-error" };
  }
  if (!isObject(result)) return { ok: false, reason: "probe-error" };
  if (result.error === "ENOENT") return { ok: false, reason: "cli-missing" };
  if (result.error === "ETIMEDOUT") return { ok: false, reason: "timeout" };
  if (result.error || result.status !== 0) {
    const text = String(result.stderr ?? "");
    if (kind === "r2" && /NoSuchBucket/.test(text)) return { ok: false, reason: "bucket-not-found" };
    if (kind === "r2" && /AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|ExpiredToken|Unauthorized|Forbidden/.test(text)) {
      return { ok: false, reason: "credentials-rejected" };
    }
    return { ok: false, reason: "cli-failed" };
  }
  return { ok: true, stdout: typeof result.stdout === "string" ? result.stdout : "" };
}

// One page of an Atlas Admin API list: `{ links, results, totalCount }`. A count
// that is present must be a plain non-negative integer; a count that is odd is
// not the same as a count that is absent, so it cannot be used to reach `gone`.
// Atlas calls `totalCount` an estimate, so a `next` link outranks it: a page
// that points to another page is cut short whatever the count says.
function readPage(stdout) {
  const parsed = parseJson(stdout);
  if (!parsed.ok || !isObject(parsed.value) || !Array.isArray(parsed.value.results)) {
    return { reason: "output-unparsed" };
  }
  const { links, results, totalCount } = parsed.value;
  if (totalCount !== undefined && !isCount(totalCount)) return { reason: "output-unparsed" };
  if (links !== undefined && (!Array.isArray(links) || !links.every(isObject))) return { reason: "output-unparsed" };
  if (links !== undefined && links.some((link) => link.rel === "next")) return { reason: "listing-incomplete" };
  // Without a count, only a page shorter than the page size is known to be the last.
  const complete = totalCount === undefined ? results.length < Number(PAGE_SIZE) : results.length >= totalCount;
  return complete ? { results } : { reason: "listing-incomplete" };
}

// --- scope: is this login looking at the right account? --------------------

// A project list that shows only some unrelated project reads as "nothing here"
// just as a wrong login does. So absence is believed only when the operator has
// named project ids and every one of them is visible. The ids are compared and
// never sent to a command or printed; extra visible projects are fine.
function scopeReason(config, provider, visibleIds) {
  const scope = config && config[provider];
  const expected = scope && scope.expectedProjectIds;
  if (!Array.isArray(expected) || expected.length === 0 || !expected.every(isName)) return "scope-not-set";
  const visible = new Set(visibleIds);
  return expected.every((id) => visible.has(id)) ? null : "scope-project-missing";
}

// --- R2: the mongo/ prefix -------------------------------------------------

// Reads the reply of one `--no-paginate` listing call. Blank output is refused:
// a listing with nothing in it still prints an object, so silence is not proof
// that the prefix is empty. Only an explicit `IsTruncated: false` says that the
// reply holds everything; a reply that leaves the field out proves nothing.
function readReply(stdout, tokenKeys) {
  const parsed = parseJson(stdout);
  if (!parsed.ok || !isObject(parsed.value)) return { reason: "output-unparsed" };
  const reply = parsed.value;
  if (reply.IsTruncated === true || tokenKeys.some((key) => reply[key])) return { reason: "listing-incomplete" };
  if (reply.IsTruncated !== false) return { reason: "output-unparsed" };
  return { reply };
}

// A list the reply leaves out is empty; a list it names must be a real list. An
// explicit `null` is not an empty list: a reply that says it returned a key and
// carries `Contents: null` must not read as an empty prefix.
const listOrEmpty = (value) => (value === undefined ? [] : value);

function readR2Listing(stdout) {
  const read = readReply(stdout, ["NextContinuationToken", "NextToken"]);
  if (read.reason) return read;
  const contents = listOrEmpty(read.reply.Contents);
  if (!Array.isArray(contents)) return { reason: "output-unparsed" };
  // `KeyCount` is how many keys the reply holds (no delimiter is used, so every
  // key is in `Contents`). When it is there it has to agree with the list.
  if (read.reply.KeyCount !== undefined && read.reply.KeyCount !== contents.length) return { reason: "output-unparsed" };
  const objects = [];
  for (const entry of contents) {
    const modified = isObject(entry) ? toIso(entry.LastModified) : null;
    if (modified === null || !isName(entry.Key) || !entry.Key.startsWith("mongo/") || !isCount(entry.Size)) {
      return { reason: "output-unparsed" };
    }
    objects.push({ key: entry.Key, size: entry.Size, modified });
  }
  return { objects };
}

function readR2Uploads(stdout) {
  const read = readReply(stdout, ["NextKeyMarker", "NextUploadIdMarker"]);
  if (read.reason) return read;
  const entries = listOrEmpty(read.reply.Uploads);
  if (!Array.isArray(entries)) return { reason: "output-unparsed" };
  const uploads = [];
  for (const entry of entries) {
    const started = isObject(entry) ? toIso(entry.Initiated) : null;
    if (started === null || !isName(entry.Key) || !entry.Key.startsWith(INCOMING_PREFIX)) {
      return { reason: "output-unparsed" };
    }
    uploads.push({ key: entry.Key, started });
  }
  return { uploads };
}

function r2Row(id, objects, counts) {
  if (objects.length === 0) return makeRow(id, "gone", { counts });
  const bytes = objects.reduce((sum, object) => sum + object.size, 0);
  return makeRow(id, "present", { counts, bytes, ...span(objects.map((object) => object.modified)) });
}

// Present when a completed object or an unfinished upload sits under
// mongo/.incoming/. Gone only when the key listing and the upload listing both
// came back complete and empty; an upload listing that failed leaves it unknown.
function incomingRow(objects, pending) {
  const id = "r2-incoming";
  const uploads = pending.uploads ?? [];
  const counts = { objects: objects.length, ...(pending.uploads ? { uploads: uploads.length } : {}) };
  const stamps = [...objects.map((object) => object.modified), ...uploads.map((upload) => upload.started)];
  if (stamps.length > 0) {
    // Bytes are those of the completed objects; an unfinished upload is not sized.
    const bytes = objects.length > 0 ? objects.reduce((sum, object) => sum + object.size, 0) : undefined;
    return makeRow(id, "present", { counts, bytes, ...span(stamps) });
  }
  if (pending.reason) return makeRow(id, "unknown", { reason: pending.reason });
  return makeRow(id, "gone", { counts });
}

const r2Args = (verb, prefix, r2) => [
  ...["s3api", verb, "--bucket", r2.bucket, "--prefix", prefix],
  ...["--endpoint-url", `https://${r2.accountId}.r2.cloudflarestorage.com`],
  ...["--region", "auto", "--output", "json", "--no-paginate"],
];

async function probeR2(run, config) {
  const r2 = config && config.r2;
  if (!r2 || !r2.accountId || !r2.bucket) return unknownRows(R2_IDS, "not-configured");
  // The upload listing is read first and the key listing second, on purpose. A
  // backup that finishes between the two calls leaves the upload listing and
  // shows up as an object, and R2 lists objects with strong consistency, so the
  // key listing sees it. In the other order, an upload still running at the
  // first call could finish before the second and appear in neither.
  const unfinished = await call(run, "aws", r2Args("list-multipart-uploads", INCOMING_PREFIX, r2), "r2");
  const pending = unfinished.ok ? readR2Uploads(unfinished.stdout) : { reason: unfinished.reason };
  const listed = await call(run, "aws", r2Args("list-objects-v2", "mongo/", r2), "r2");
  if (!listed.ok) return unknownRows(R2_IDS, listed.reason);
  const read = readR2Listing(listed.stdout);
  if (read.reason) return unknownRows(R2_IDS, read.reason);

  const group = { archives: [], sidecars: [], other: [], incoming: [], pinned: [] };
  for (const object of read.objects) {
    if (object.key.endsWith("/") && object.size === 0) continue; // a folder marker, not data
    if (object.key.startsWith("mongo/.incoming/")) group.incoming.push(object);
    else if (object.key === PINNED_ARCHIVE_KEY || object.key === `${PINNED_ARCHIVE_KEY}.sha256`) group.pinned.push(object);
    else if (object.key.endsWith(".archive.gz")) group.archives.push(object);
    else if (object.key.endsWith(".sha256")) group.sidecars.push(object);
    else group.other.push(object);
  }
  return [
    r2Row("r2-archives", [...group.archives, ...group.sidecars, ...group.other], {
      archives: group.archives.length,
      sidecars: group.sidecars.length,
      other: group.other.length,
    }),
    incomingRow(group.incoming, pending),
    r2Row("r2-pinned-archive", group.pinned, { objects: group.pinned.length }),
  ];
}

// --- Railway: services, volumes, backups -----------------------------------

const edgeCount = (connection) => (isObject(connection) && Array.isArray(connection.edges) ? connection.edges.length : null);

async function readRailwayProject(run, id) {
  const result = await call(run, "railway", ["api", RAILWAY_PROJECT_QUERY, "--raw-var", `id=${id}`, "--compact"]);
  if (!result.ok) return { reason: result.reason };
  const parsed = parseJson(result.stdout);
  if (!parsed.ok || !isObject(parsed.value)) return { reason: "output-unparsed" };
  if (Array.isArray(parsed.value.errors) && parsed.value.errors.length > 0) return { reason: "cli-failed" };
  const project = isObject(parsed.value.data) ? parsed.value.data.project : parsed.value.project;
  // The reply must be about the project that was asked for: two empty lists for
  // some other project say nothing about this one.
  if (!isObject(project) || project.id !== id) return { reason: "output-unparsed" };
  const services = edgeCount(project.services);
  const volumes = edgeCount(project.volumes);
  if (services === null || volumes === null) return { reason: "output-unparsed" };
  return { services, volumes };
}

async function probeRailway(run, config) {
  const listed = await call(run, "railway", ["list", "--json"]);
  if (!listed.ok) return unknownRows(RAILWAY_IDS, listed.reason);
  const parsed = parseJson(listed.stdout);
  if (!parsed.ok || !Array.isArray(parsed.value) || !parsed.value.every((project) => isObject(project) && isName(project.id))) {
    return unknownRows(RAILWAY_IDS, "output-unparsed");
  }
  // A login that sees no project at all cannot be told apart from a wrong login.
  if (parsed.value.length === 0) return unknownRows(RAILWAY_IDS, "no-projects-visible");
  const scope = scopeReason(config, "railway", parsed.value.map((project) => project.id));

  let readable = 0;
  let services = 0;
  let volumes = 0;
  let failure = null;
  for (const { id } of parsed.value) {
    const read = await readRailwayProject(run, id);
    if (read.reason) {
      failure ??= read.reason;
      continue;
    }
    readable += 1;
    services += read.services;
    volumes += read.volumes;
  }
  // Something found counts even when another project could not be read; only
  // "nothing found everywhere" needs every project to have been read, and the
  // login to have been shown to be the right one.
  const settle = (id, key, total) => {
    if (total > 0) return makeRow(id, "present", { counts: { projects: readable, [key]: total } });
    if (failure) return makeRow(id, "unknown", { reason: failure });
    if (scope) return makeRow(id, "unknown", { reason: scope });
    return makeRow(id, "gone", { counts: { projects: readable, [key]: 0 } });
  };
  const servicesRow = settle("railway-services", "services", services);
  const volumesRow = settle("railway-volumes", "volumes", volumes);
  // Railway keeps a volume's backups with the volume and removes them when the
  // volume is wiped. Deleting a service leaves its volume behind, so volumes
  // are read on their own, and backups are derived only once no volume is left.
  let backupsRow;
  if (volumesRow.status === "gone") backupsRow = makeRow("railway-backups", "gone", { basis: "derived" });
  else if (volumesRow.status === "present") backupsRow = makeRow("railway-backups", "unknown", { reason: "backups-not-listed" });
  else backupsRow = makeRow("railway-backups", "unknown", { reason: volumesRow.reason });
  return [servicesRow, volumesRow, backupsRow];
}

// --- Atlas: clusters, including those deleted with retained backups --------

async function probeAtlas(run, config) {
  const id = "atlas-clusters";
  const groups = await call(run, "atlas", ["api", "projects", "listGroups", "--itemsPerPage", PAGE_SIZE]);
  if (!groups.ok) return unknownRows([id], groups.reason);
  const page = readPage(groups.stdout);
  if (page.reason) return unknownRows([id], page.reason);
  const valid = (project) => isObject(project) && isName(project.id) && (project.clusterCount === undefined || isCount(project.clusterCount));
  if (!page.results.every(valid)) return unknownRows([id], "output-unparsed");
  if (page.results.length === 0) return unknownRows([id], "no-projects-visible");
  const scope = scopeReason(config, "atlas", page.results.map((project) => project.id));

  let readable = 0;
  let clusters = 0;
  let failure = null;
  for (const project of page.results) {
    // The project's own cluster count is a floor, even if its cluster list fails.
    const floor = project.clusterCount ?? 0;
    let count = floor > 0 ? floor : null;
    const listed = await call(run, "atlas", [
      ...["api", "clusters", "listClusters", "--groupId", project.id],
      ...["--includeDeletedWithRetainedBackups", "--itemsPerPage", PAGE_SIZE],
    ]);
    if (!listed.ok) {
      failure ??= listed.reason;
    } else {
      const clusterPage = readPage(listed.stdout);
      if (clusterPage.reason) failure ??= clusterPage.reason;
      else count = Math.max(clusterPage.results.length, floor);
    }
    if (count === null) continue;
    readable += 1;
    clusters += count;
  }
  if (clusters > 0) return [makeRow(id, "present", { counts: { projects: readable, clusters } })];
  if (failure) return unknownRows([id], failure);
  if (scope) return unknownRows([id], scope);
  return [makeRow(id, "gone", { counts: { projects: readable, clusters: 0 } })];
}

// --- Depot: the weekly restore drill ---------------------------------------

// The drill restores into a throwaway container and uploads no artifact, so a
// finished run holds nothing. A run still queued or running holds a live
// restore, and any artifact on a drill run would be a copy.
//
// A login in some other organization lists nothing, the same as an organization
// with no runs, so the operator names the organization and it goes into both
// commands; without it no command runs. The repository is pinned the same way,
// and every entry must say it belongs to that repository.
async function probeDepot(run, config) {
  const id = "depot-restore-drill";
  const org = config && config.depot && config.depot.orgId;
  if (!isName(org)) return unknownRows([id], "scope-not-set");
  const listed = await call(run, "depot", [
    ...["ci", "workflow", "list", "--org", org, "--repo", DEPOT_REPO],
    ...["--name", DRILL_NAME, "-n", String(DEPOT_RUN_LIMIT), "--output", "json"],
  ]);
  if (!listed.ok) return unknownRows([id], listed.reason);
  const parsed = parseJson(listed.stdout);
  if (!parsed.ok || !Array.isArray(parsed.value) || !parsed.value.every(isObject)) {
    return unknownRows([id], "output-unparsed");
  }
  const drills = [];
  for (const entry of parsed.value) {
    // An entry that cannot say which repository and workflow it belongs to could
    // be a drill run, and one from another repository means the filter did not
    // do what the command asked.
    if (!isName(entry.workflow_path) || !isName(entry.repo)) return unknownRows([id], "output-unparsed");
    if (entry.repo.toLowerCase() !== DEPOT_REPO) return unknownRows([id], "output-unparsed");
    if (entry.workflow_path !== DRILL_PATH) continue; // a name match from another workflow
    const created = toIso(entry.created_at);
    if (!isName(entry.run_id) || !isName(entry.workflow_id) || !DRILL_STATUSES.has(entry.status) || created === null) {
      return unknownRows([id], "output-unparsed");
    }
    drills.push({
      runId: entry.run_id,
      workflowId: entry.workflow_id,
      active: entry.status === "queued" || entry.status === "running",
      created,
    });
  }
  drills.sort((a, b) => (a.created < b.created ? 1 : -1));

  let artifacts = 0;
  let bytes = 0;
  let failure = null;
  const checked = drills.slice(0, MAX_ARTIFACT_RUNS);
  for (const drill of checked) {
    const found = await call(run, "depot", [
      ...["ci", "artifacts", "list", drill.runId, "--workflow", drill.workflowId],
      ...["--org", org, "--output", "json"],
    ]);
    if (!found.ok) {
      failure ??= found.reason;
      continue;
    }
    const body = parseJson(found.stdout);
    const items = body.ok && isObject(body.value) && Array.isArray(body.value.artifacts) ? body.value.artifacts : null;
    if (items === null || !items.every((item) => isObject(item) && isCount(item.size_bytes))) {
      failure ??= "output-unparsed";
      continue;
    }
    artifacts += items.length;
    bytes += items.reduce((sum, item) => sum + item.size_bytes, 0);
  }
  // A full run list, or runs left unchecked, may hide an older copy.
  if (drills.length > checked.length || parsed.value.length >= DEPOT_RUN_LIMIT) failure ??= "listing-incomplete";

  const active = drills.filter((drill) => drill.active).length;
  const fields = {
    counts: { runs: drills.length, active, artifacts },
    ...(artifacts > 0 ? { bytes } : {}),
    ...span(drills.map((drill) => drill.created)),
  };
  if (active > 0 || artifacts > 0) return [makeRow(id, "present", fields)];
  if (failure) return unknownRows([id], failure);
  return [makeRow(id, "gone", fields)];
}

// --- team machines: written attestations -----------------------------------

// Throwaway restores on a person's machine can only be confirmed by that
// person, in writing. The file lists one entry per holder, by role; roles are
// never printed. A confirmation counts only from an entry that names its holder
// with a role no other entry uses, so an anonymous or repeated entry cannot
// stand in for the people who still have to answer.
function teamMachines(holders) {
  const id = "team-machines";
  if (holders === null || holders === undefined) return makeRow(id, "unknown", { reason: "no-attestations" });
  if (!isObject(holders) || !Array.isArray(holders.holders)) return makeRow(id, "unknown", { reason: "holders-file-invalid" });
  if (holders.holders.length === 0) return makeRow(id, "unknown", { reason: "no-attestations" });

  let gone = 0;
  let present = 0;
  let pending = 0;
  let invalid = 0;
  const stamps = [];
  const roles = new Set();
  for (const holder of holders.holders) {
    const role = isObject(holder) && typeof holder.role === "string" ? holder.role.trim().toLowerCase() : "";
    const identified = role !== "" && !roles.has(role);
    if (role !== "") roles.add(role);
    if (!isObject(holder) || !["present", "gone", "unknown"].includes(holder.status)) {
      invalid += 1;
    } else if (holder.status === "present") {
      present += 1;
    } else if (holder.status === "unknown" || holder.confirmed_at === undefined) {
      pending += 1;
    } else if (!identified || toIso(holder.confirmed_at) === null) {
      invalid += 1;
    } else {
      gone += 1;
      stamps.push(toIso(holder.confirmed_at));
    }
  }
  const counts = { holders: holders.holders.length, confirmed_gone: gone, still_hold: present };
  if (present > 0) return makeRow(id, "present", { counts });
  if (invalid > 0) return makeRow(id, "unknown", { reason: "holders-file-invalid", counts });
  if (pending > 0) return makeRow(id, "unknown", { reason: "holder-not-confirmed", counts });
  return makeRow(id, "gone", { counts, ...span(stamps) });
}

// --- the inventory ---------------------------------------------------------

export async function runInventory({ exec, config = {}, holders = null, now = new Date(), mode = "injected" }) {
  const run = async (file, args) => {
    assertReadOnly(file, args);
    return exec(file, args);
  };
  const probes = [
    [R2_IDS, () => probeR2(run, config)],
    [RAILWAY_IDS, () => probeRailway(run, config)],
    [["atlas-clusters"], () => probeAtlas(run, config)],
    [["depot-restore-drill"], () => probeDepot(run, config)],
    [["team-machines"], async () => [teamMachines(holders)]],
  ];
  const rows = new Map();
  for (const [ids, probe] of probes) {
    let produced;
    try {
      produced = await probe();
    } catch {
      produced = unknownRows(ids, "probe-error");
    }
    for (const copy of produced) rows.set(copy.id, copy);
  }
  const copies = COPY_IDS.map((id) => rows.get(id));
  const summary = { present: 0, gone: 0, unknown: 0 };
  for (const copy of copies) summary[copy.status] += 1;
  const verdict = summary.present > 0 ? "not-gone" : summary.unknown > 0 ? "incomplete" : "all-gone";
  const exitCode = { "not-gone": 1, incomplete: 2, "all-gone": 0 }[verdict];
  return {
    schema_version: 1,
    generated_at: now.toISOString(),
    mode,
    copies,
    summary,
    verdict,
    exit_code: exitCode,
  };
}

// --- output ----------------------------------------------------------------

export function formatText(report) {
  const lines = [`Copies inventory (${report.mode}) at ${report.generated_at}`];
  for (const copy of report.copies) {
    const parts = [];
    if (copy.reason) parts.push(`reason=${copy.reason}`);
    if (copy.basis) parts.push(`basis=${copy.basis}`);
    for (const [key, value] of Object.entries(copy.counts)) parts.push(`${key}=${value}`);
    if (copy.bytes !== undefined) parts.push(`bytes=${copy.bytes}`);
    if (copy.oldest) parts.push(`oldest=${copy.oldest}`);
    if (copy.newest) parts.push(`newest=${copy.newest}`);
    lines.push(`${copy.id.padEnd(20)} ${copy.status.padEnd(8)} ${parts.join(" ")}`.trimEnd());
  }
  const { present, gone, unknown } = report.summary;
  lines.push(`Verdict: ${report.verdict} (present=${present}, gone=${gone}, unknown=${unknown})`);
  return `${lines.join("\n")}\n`;
}

export function formatJson(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}

// --- command line ----------------------------------------------------------

const USAGE = [
  "Usage: node scripts/backup/copies-inventory.mjs --fixtures FILE [--holders FILE] [--json]",
  "       node scripts/backup/copies-inventory.mjs --live [--holders FILE] [--json]",
].join("\n");

function usageError(message) {
  return Object.assign(new Error(message), { code: "EUSAGE" });
}

export function parseArgs(argv) {
  const options = { mode: null, fixtures: null, holders: null, json: false };
  const takeValue = (index, flag) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw usageError(`${flag} needs a value`);
    return value;
  };
  const setMode = (mode) => {
    if (options.mode !== null) throw usageError("choose one of --live and --fixtures");
    options.mode = mode;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--live") {
      setMode("live");
    } else if (arg === "--fixtures") {
      setMode("fixtures");
      options.fixtures = takeValue(index, arg);
      index += 1;
    } else if (arg === "--holders") {
      options.holders = takeValue(index, arg);
      index += 1;
    } else if (arg === "--json") {
      options.json = true;
    } else {
      throw usageError(`unsupported argument: ${arg}`);
    }
  }
  if (options.mode === null) throw usageError("choose one of --live and --fixtures");
  return options;
}

function liveExec(file, args) {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { encoding: "utf8", timeout: EXEC_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) return resolve({ status: 0, stdout, stderr });
        const text = { stdout: stdout ?? "", stderr: stderr ?? "" };
        if (error.code === "ENOENT") return resolve({ status: null, stdout: "", stderr: "", error: "ENOENT" });
        if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ status: null, ...text, error: "EFAILED" });
        if (error.killed) return resolve({ status: null, stdout: "", stderr: "", error: "ETIMEDOUT" });
        return resolve({ status: typeof error.code === "number" ? error.code : null, ...text });
      },
    );
    // A CLI that asks a question gets end-of-file instead of waiting for the timeout.
    if (child.stdin) child.stdin.end();
  });
}

function fixtureExec(calls) {
  const answers = new Map(calls.map((entry) => [JSON.stringify(entry.argv), entry]));
  return async (file, args) => {
    const entry = answers.get(JSON.stringify([file, ...args]));
    // A command the recording does not hold behaves like a missing CLI.
    if (!entry) return { status: null, stdout: "", stderr: "", error: "ENOENT" };
    return {
      status: entry.status === undefined ? 0 : entry.status,
      stdout: entry.stdout ?? "",
      stderr: entry.stderr ?? "",
      error: entry.error,
    };
  };
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

const validCall = (entry) => isObject(entry) && Array.isArray(entry.argv) && entry.argv.every((part) => typeof part === "string");

// "id-one, id-two" -> ["id-one", "id-two"]; anything else is an empty list.
const idList = (text) =>
  typeof text === "string"
    ? text
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== "")
    : [];

export async function main(argv = process.argv.slice(2), io = {}) {
  const out = io.out ?? ((text) => process.stdout.write(text));
  const err = io.err ?? ((text) => process.stderr.write(text));
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (error && error.code === "EUSAGE") {
      err(`${error.message}\n${USAGE}\n`);
      return 64;
    }
    throw error;
  }
  const holders = options.holders === null ? null : readJsonFile(options.holders);

  let exec;
  let config;
  let now = new Date();
  if (options.mode === "fixtures") {
    const fixture = readJsonFile(options.fixtures);
    if (!isObject(fixture) || !Array.isArray(fixture.calls) || !fixture.calls.every(validCall)) {
      err(`the fixtures file is not a recording this script can read\n${USAGE}\n`);
      return 64;
    }
    exec = fixtureExec(fixture.calls);
    config = {
      r2: isObject(fixture.r2) ? { accountId: fixture.r2.account_id, bucket: fixture.r2.bucket } : null,
      railway: { expectedProjectIds: Array.isArray(fixture.railway_projects) ? fixture.railway_projects : [] },
      atlas: { expectedProjectIds: Array.isArray(fixture.atlas_projects) ? fixture.atlas_projects : [] },
      depot: { orgId: typeof fixture.depot_org === "string" ? fixture.depot_org.trim() : "" },
    };
    if (toIso(fixture.now) !== null) now = new Date(fixture.now);
  } else {
    const env = io.env ?? process.env;
    exec = io.exec ?? liveExec;
    const accountId = env.COPIES_INVENTORY_R2_ACCOUNT_ID;
    const bucket = env.COPIES_INVENTORY_R2_BUCKET;
    config = {
      r2: accountId && bucket ? { accountId, bucket } : null,
      railway: { expectedProjectIds: idList(env.COPIES_INVENTORY_RAILWAY_PROJECT_IDS) },
      atlas: { expectedProjectIds: idList(env.COPIES_INVENTORY_ATLAS_PROJECT_IDS) },
      depot: { orgId: typeof env.COPIES_INVENTORY_DEPOT_ORG_ID === "string" ? env.COPIES_INVENTORY_DEPOT_ORG_ID.trim() : "" },
    };
  }

  const report = await runInventory({ exec, config, holders, now, mode: options.mode });
  out(options.json ? formatJson(report) : formatText(report));
  return report.exit_code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main();
}
