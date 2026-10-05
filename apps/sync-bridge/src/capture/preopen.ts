// Pre-open assertions (#3020 S3, plan §6.1 and §7).
//
// Run before a stream is opened. Every start needs a replica set on server
// 8.0.x (the version probes 1-5 proved) whose changeStreamOptions cluster
// parameter is readable. An archive start must also lie inside both windows
// it depends on, each with a margin (24 h by default):
//
// - the oplog: its first entry must be at or before startAt - margin, or the
//   stream would miss writes made between the dump and the first entry;
// - the pre/post images: now - startAt must stay below expireAfterSeconds -
//   margin, or post-images the stream replays may already have expired.
//
// A resume start given the stored resume point (`resumeAt`, the clusterTime
// of the last committed group) must still be covered by both windows, which
// `run` checks before it resumes from a stored token and clear-halt before it
// lets a halted bridge resume (plan §7 errors, runbook section 12: the 72 h
// clock):
//
// - the oplog: its first entry must be at or before resumeAt
//   (RESUME_BEFORE_OPLOG), or the stored token can no longer resume;
// - the images: now - resumeAt must stay below expireAfterSeconds
//   (RESUME_TOO_OLD_FOR_IMAGES), or the events the stream replays have lost
//   their post-images. With expiry "off" the images live as long as their
//   oplog entries, so the oplog rule covers them.
//
// Both are re-seed verdicts. Inside both windows but with less than the
// margin left on either, the result is ok with `marginLow: true`, so the
// caller can page while the token still resumes. The margin left on the
// oplog is measured as resumeAt minus the first entry's time.
//
// Given the contracted collections (`contracted`), every start also needs
// each of them to exist in the application database (plan §7: the bridge
// asserts at startup that every contracted collection exists), or the result
// is CONTRACTED_COLLECTION_MISSING with the count only, never a name. It is
// checked last, once the windows have passed, so a lost archive start, or a
// lost resume point given as `resumeAt`, is marked for a re-seed at once,
// never hidden behind this halt; a resume start without `resumeAt` has no
// window checked first. It is not a re-seed verdict: creating the
// collections fixes it.
// contractedCollections() lists them from the code contracts: every
// contracted collection of the database whose disposition is not
// exclude-ephemeral.
//
// While `run` applies, the 5-minute checks (src/ops/checks.ts) read the same
// source: windowCheck() applies the resume rules above to the stored resume
// point, or the archive rules to an archive start no group has committed
// past yet (the rules a restart would meet), without the server checks, and
// reports what is left of each window; namespacesWithoutImages() lists the
// regular collections whose changeStreamPreAndPostImages is not enabled
// (plan §7, future collections). Each of their reads can carry a server-side
// time limit (maxTimeMS), so the server ends a read the check gave up on.
//
// A failure is returned as a code, never thrown, with `reseed` true when only
// a fresh archive (a new start) can fix it, and false when the fix is server
// configuration. Only server-side refusals become codes; a network error is
// thrown. Results carry no value, id or connection string.

import { MongoServerError, type Document, type MongoClient } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { CODE_CONTRACTS, loadCodeContracts, resolveNamespace } from "../../../../packages/data-model/src/roundtrip/namespaces.ts";
import { RegistryError } from "../apply/transform-registry.ts";
import type { StreamStart } from "./stream.ts";

export type PreOpenCode =
  | "NOT_A_REPLICA_SET"
  | "SERVER_VERSION_UNSUPPORTED"
  | "PREIMAGE_CONFIG_UNREADABLE"
  | "START_BEFORE_OPLOG"
  | "START_MARGIN_TOO_SMALL"
  | "PREIMAGE_EXPIRY_OFF"
  | "START_TOO_OLD_FOR_IMAGES"
  | "RESUME_BEFORE_OPLOG"
  | "RESUME_TOO_OLD_FOR_IMAGES"
  | "CONTRACTED_COLLECTION_MISSING";

export type PreOpenResult =
  /** marginLow is present, and true, only for a resume start under the margin. */
  | { readonly ok: true; readonly marginLow?: true }
  /** `missing` is present only with CONTRACTED_COLLECTION_MISSING: how many are missing. */
  | { readonly ok: false; readonly code: PreOpenCode; readonly reseed: boolean; readonly missing?: number };

export interface PreOpenOptions {
  /** The margin on both windows, in seconds (plan §6.1: 24 h). */
  readonly marginSeconds?: number;
  /**
   * For a resume start: the group_max_cluster_time of the last committed
   * group. Null or absent skips the resume window checks.
   */
  readonly resumeAt?: OplogTs | null;
  /**
   * The collections that must exist in `database` (contractedCollections()).
   * Absent skips the check.
   */
  readonly contracted?: { readonly database: string; readonly collections: readonly string[] };
}

/** What is left of each window at a resume point, in seconds. */
export interface WindowMargins {
  /** The oplog before the resume point: resumeAt minus the first entry's time. */
  readonly oplogSeconds: number;
  /** Until the resume point's post-images expire, or "off" when they live as long as their oplog entries. */
  readonly imageSeconds: number | "off";
  readonly marginSeconds: number;
}

/** Inside the windows, with the margins left; marginLow only from the resume rules. */
type WindowOk = { readonly ok: true; readonly marginLow?: true; readonly margins: WindowMargins };

/** The resume rules' verdict: clear-halt's re-seed codes, or ok with the margins left. */
type ResumeVerdict =
  | WindowOk
  | { readonly ok: false; readonly code: "RESUME_BEFORE_OPLOG" | "RESUME_TOO_OLD_FOR_IMAGES"; readonly reseed: true };

/** The archive rules' verdict: refused at the margin, so never marginLow, or ok with the margins left. */
type ArchiveVerdict =
  | WindowOk
  | {
      readonly ok: false;
      readonly code: "START_BEFORE_OPLOG" | "START_MARGIN_TOO_SMALL" | "START_TOO_OLD_FOR_IMAGES";
      readonly reseed: true;
    }
  | { readonly ok: false; readonly code: "PREIMAGE_EXPIRY_OFF"; readonly reseed: false };

export type WindowResult =
  | ResumeVerdict
  | ArchiveVerdict
  | { readonly ok: false; readonly code: "PREIMAGE_CONFIG_UNREADABLE"; readonly reseed: false };

export interface WindowCheckOptions extends Pick<PreOpenOptions, "marginSeconds"> {
  /**
   * The point is an archive start no group has committed past yet: the
   * archive rules apply, as they would to a restart, not the resume rules.
   */
  readonly archive?: boolean;
  /** The server-side time limit of each read, in milliseconds (the check's timeout). Absent, none. */
  readonly maxTimeMS?: number;
}

/** A command's maxTimeMS field, when there is a limit. */
function limitOf(maxTimeMS: number | undefined): { readonly maxTimeMS?: number } {
  return maxTimeMS === undefined ? {} : { maxTimeMS };
}

const DEFAULT_MARGIN_SECONDS = 86_400;

const SUPPORTED_VERSION = "8.0.";

function refuse(code: PreOpenCode, reseed: boolean): PreOpenResult {
  return { ok: false, code, reseed };
}

/** expireAfterSeconds of preAndPostImages: seconds, "off", or null when unreadable. */
function imageExpiry(reply: Document): number | "off" | null {
  const parameters: unknown = reply.clusterParameters;
  if (!Array.isArray(parameters)) return null;
  const options = parameters.find(
    (parameter: unknown) => (parameter as { _id?: unknown } | null)?._id === "changeStreamOptions",
  ) as { preAndPostImages?: { expireAfterSeconds?: unknown } } | undefined;
  const expiry = options?.preAndPostImages?.expireAfterSeconds;
  if (expiry === "off") return "off";
  if (typeof expiry === "number" && Number.isFinite(expiry) && expiry >= 0) return expiry;
  return null;
}

async function readImageExpiry(client: MongoClient, maxTimeMS?: number): Promise<number | "off" | null> {
  try {
    return imageExpiry(await client.db("admin").command({ getClusterParameter: "changeStreamOptions", ...limitOf(maxTimeMS) }));
  } catch (error) {
    if (error instanceof MongoServerError) return null;
    throw error;
  }
}

/** The ts of the first entry in local.oplog.rs, or null when it is empty. */
async function firstOplogTs(client: MongoClient, maxTimeMS?: number): Promise<OplogTs | null> {
  const reply = await client.db("local").command({
    find: "oplog.rs",
    filter: {},
    sort: { $natural: 1 },
    projection: { ts: 1, _id: 0 },
    limit: 1,
    singleBatch: true,
    ...limitOf(maxTimeMS),
  });
  const first = (reply.cursor?.firstBatch as Array<{ ts?: { t: number; i: number } }> | undefined)?.[0];
  return first?.ts === undefined ? null : { t: first.ts.t, i: first.ts.i };
}

/** The resume rules (see the top of this file) for `resumeAt`, given the first oplog entry and the image expiry. */
function resumeVerdict(
  first: OplogTs | null,
  expiry: number | "off",
  resumeAt: OplogTs,
  nowSeconds: number,
  margin: number,
): ResumeVerdict {
  if (first === null || compareTs(resumeAt, first) < 0) return { ok: false, code: "RESUME_BEFORE_OPLOG", reseed: true };
  const oplogSeconds = resumeAt.t - first.t;
  let low = oplogSeconds < margin;
  let imageSeconds: number | "off" = "off";
  if (expiry !== "off") {
    imageSeconds = expiry - (nowSeconds - resumeAt.t);
    if (imageSeconds <= 0) return { ok: false, code: "RESUME_TOO_OLD_FOR_IMAGES", reseed: true };
    if (imageSeconds <= margin) low = true;
  }
  const margins = { oplogSeconds, imageSeconds, marginSeconds: margin };
  return low ? { ok: true, marginLow: true, margins } : { ok: true, margins };
}

/**
 * The archive rules (see the top of this file) for `startAt`, given the first
 * oplog entry and the image expiry, with the margins left when they pass.
 */
function archiveVerdict(
  first: OplogTs | null,
  expiry: number | "off",
  startAt: OplogTs,
  nowSeconds: number,
  margin: number,
): ArchiveVerdict {
  // An empty oplog cannot cover any start; a replica set always has one entry.
  if (first === null || compareTs(startAt, first) < 0) return { ok: false, code: "START_BEFORE_OPLOG", reseed: true };
  if (compareTs(first, { t: startAt.t - margin, i: startAt.i }) > 0) return { ok: false, code: "START_MARGIN_TOO_SMALL", reseed: true };

  if (expiry === "off") return { ok: false, code: "PREIMAGE_EXPIRY_OFF", reseed: false };
  if (nowSeconds - startAt.t >= expiry - margin) return { ok: false, code: "START_TOO_OLD_FOR_IMAGES", reseed: true };
  const margins = { oplogSeconds: startAt.t - first.t, imageSeconds: expiry - (nowSeconds - startAt.t), marginSeconds: margin };
  return { ok: true, margins };
}

/**
 * The 5-minute window check (plan §6.1 and §7; src/ops/checks.ts) at `now`,
 * with the margins left: the resume rules for the stored resume point `at`,
 * or with `archive` the archive rules for an archive start no group has
 * committed past yet. Reads getClusterParameter and the first oplog entry,
 * each under `maxTimeMS` when given; writes nothing. An unreadable
 * changeStreamOptions is PREIMAGE_CONFIG_UNREADABLE; a network error is
 * thrown.
 */
export async function windowCheck(client: MongoClient, at: OplogTs, now: Date, options: WindowCheckOptions = {}): Promise<WindowResult> {
  const expiry = await readImageExpiry(client, options.maxTimeMS);
  if (expiry === null) return { ok: false, code: "PREIMAGE_CONFIG_UNREADABLE", reseed: false };
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const first = await firstOplogTs(client, options.maxTimeMS);
  const margin = options.marginSeconds ?? DEFAULT_MARGIN_SECONDS;
  if (options.archive === true) return archiveVerdict(first, expiry, at, nowSeconds, margin);
  return resumeVerdict(first, expiry, at, nowSeconds, margin);
}

/**
 * The `database.collection` namespaces whose changeStreamPreAndPostImages is
 * not enabled (anything but `enabled: true`), sorted, from one
 * listCollections, under `maxTimeMS` when given. Regular collections only:
 * views, time series and system.* cannot hold the option, as ops-run
 * images-on skips them.
 */
export async function namespacesWithoutImages(
  client: MongoClient,
  database: string,
  options: Pick<WindowCheckOptions, "maxTimeMS"> = {},
): Promise<string[]> {
  const listed = await client
    .db(database)
    .listCollections({ type: "collection" }, { nameOnly: false, ...limitOf(options.maxTimeMS) })
    .toArray();
  const missing: string[] = [];
  for (const info of listed) {
    if (info.name.startsWith("system.")) continue;
    const images = (info.options as { changeStreamPreAndPostImages?: { enabled?: unknown } } | undefined)?.changeStreamPreAndPostImages;
    if (images?.enabled !== true) missing.push(`${database}.${info.name}`);
  }
  // Code-unit order, never locale order.
  return missing.sort();
}

/**
 * The contracted collections of `database`, sorted: every code contract in
 * `dir` (packages/db/contracts/code by default, the transform registry's) that
 * names the database or none, and whose disposition is not
 * exclude-ephemeral. Throws a RegistryError naming a code and a file only.
 */
export function contractedCollections(database: string, dir: string | URL = CODE_CONTRACTS): string[] {
  const contracts = loadCodeContracts(dir, (code, file) => new RegistryError(code, file));
  return [...contracts.keys()].filter((collection) => resolveNamespace(contracts, database, collection).kind === "contract").sort();
}

/**
 * How many of the contracted collections `database` lacks, from one
 * listCollections (names only). A view or a time series of that name is not
 * the collection.
 */
async function missingCollections(
  client: MongoClient,
  contracted: NonNullable<PreOpenOptions["contracted"]>,
): Promise<number> {
  const listed = await client.db(contracted.database).listCollections({ type: "collection" }, { nameOnly: true }).toArray();
  const present = new Set(listed.map((info) => info.name));
  return new Set(contracted.collections.filter((name) => !present.has(name))).size;
}

/**
 * Checks that `start` can be streamed from without loss, at time `now`.
 * Reads hello, buildInfo, getClusterParameter, for an archive start or a
 * resume start with `resumeAt` the first oplog entry, and, with `contracted`
 * once the windows pass, the database's collection names. Writes nothing.
 */
export async function preOpenCheck(
  client: MongoClient,
  start: StreamStart,
  now: Date,
  options: PreOpenOptions = {},
): Promise<PreOpenResult> {
  const admin = client.db("admin");
  const hello = await admin.command({ hello: 1 });
  if (typeof hello.setName !== "string" || hello.setName === "") return refuse("NOT_A_REPLICA_SET", false);

  const build = await admin.command({ buildInfo: 1 });
  if (typeof build.version !== "string" || !build.version.startsWith(SUPPORTED_VERSION)) {
    return refuse("SERVER_VERSION_UNSUPPORTED", false);
  }

  const expiry = await readImageExpiry(client);
  if (expiry === null) return refuse("PREIMAGE_CONFIG_UNREADABLE", false);

  const windows = await windowsVerdict(client, start, expiry, now, options);
  if (!windows.ok || options.contracted === undefined) return windows;
  // Last: a lost archive start, or a lost `resumeAt`, is a re-seed at once, never hidden behind this halt.
  const missing = await missingCollections(client, options.contracted);
  return missing > 0 ? { ok: false, code: "CONTRACTED_COLLECTION_MISSING", reseed: false, missing } : windows;
}

/** The window checks of `start` (see the top of this file), once the server checks have passed. */
async function windowsVerdict(
  client: MongoClient,
  start: StreamStart,
  expiry: number | "off",
  now: Date,
  options: PreOpenOptions,
): Promise<PreOpenResult> {
  const margin = options.marginSeconds ?? DEFAULT_MARGIN_SECONDS;
  const nowSeconds = Math.floor(now.getTime() / 1000);

  if (start.kind === "resume") {
    const resumeAt = options.resumeAt ?? null;
    if (resumeAt === null) return { ok: true };
    const verdict = resumeVerdict(await firstOplogTs(client), expiry, resumeAt, nowSeconds, margin);
    if (!verdict.ok) return refuse(verdict.code, true);
    return verdict.marginLow === true ? { ok: true, marginLow: true } : { ok: true };
  }

  const verdict = archiveVerdict(await firstOplogTs(client), expiry, start.startAt, nowSeconds, margin);
  return verdict.ok ? { ok: true } : refuse(verdict.code, verdict.reseed);
}
