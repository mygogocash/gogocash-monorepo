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
// clear-halt checks before it lets a halted bridge resume (plan §7 errors,
// runbook section 12):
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
// A failure is returned as a code, never thrown, with `reseed` true when only
// a fresh archive (a new start) can fix it, and false when the fix is server
// configuration. Only server-side refusals become codes; a network error is
// thrown. Results carry no value, id or connection string.

import { MongoServerError, type Document, type MongoClient } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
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
  | "RESUME_TOO_OLD_FOR_IMAGES";

export type PreOpenResult =
  /** marginLow is present, and true, only for a resume start under the margin. */
  | { readonly ok: true; readonly marginLow?: true }
  | { readonly ok: false; readonly code: PreOpenCode; readonly reseed: boolean };

export interface PreOpenOptions {
  /** The margin on both windows, in seconds (plan §6.1: 24 h). */
  readonly marginSeconds?: number;
  /**
   * For a resume start: the group_max_cluster_time of the last committed
   * group. Null or absent skips the resume window checks.
   */
  readonly resumeAt?: OplogTs | null;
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

async function readImageExpiry(client: MongoClient): Promise<number | "off" | null> {
  try {
    return imageExpiry(await client.db("admin").command({ getClusterParameter: "changeStreamOptions" }));
  } catch (error) {
    if (error instanceof MongoServerError) return null;
    throw error;
  }
}

/** The ts of the first entry in local.oplog.rs, or null when it is empty. */
async function firstOplogTs(client: MongoClient): Promise<OplogTs | null> {
  const reply = await client.db("local").command({
    find: "oplog.rs",
    filter: {},
    sort: { $natural: 1 },
    projection: { ts: 1, _id: 0 },
    limit: 1,
    singleBatch: true,
  });
  const first = (reply.cursor?.firstBatch as Array<{ ts?: { t: number; i: number } }> | undefined)?.[0];
  return first?.ts === undefined ? null : { t: first.ts.t, i: first.ts.i };
}

/**
 * Checks that `start` can be streamed from without loss, at time `now`.
 * Reads hello, buildInfo, getClusterParameter and, for an archive start or a
 * resume start with `resumeAt`, the first oplog entry. Writes nothing.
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

  const margin = options.marginSeconds ?? DEFAULT_MARGIN_SECONDS;
  const nowSeconds = Math.floor(now.getTime() / 1000);

  if (start.kind === "resume") {
    const resumeAt = options.resumeAt ?? null;
    if (resumeAt === null) return { ok: true };
    const first = await firstOplogTs(client);
    if (first === null || compareTs(resumeAt, first) < 0) return refuse("RESUME_BEFORE_OPLOG", true);
    let low = resumeAt.t - first.t < margin;
    if (expiry !== "off") {
      const imagesLeft = expiry - (nowSeconds - resumeAt.t);
      if (imagesLeft <= 0) return refuse("RESUME_TOO_OLD_FOR_IMAGES", true);
      if (imagesLeft <= margin) low = true;
    }
    return low ? { ok: true, marginLow: true } : { ok: true };
  }

  const { startAt } = start;
  // An empty oplog cannot cover any start; a replica set always has one entry.
  const first = await firstOplogTs(client);
  if (first === null || compareTs(startAt, first) < 0) return refuse("START_BEFORE_OPLOG", true);
  if (compareTs(first, { t: startAt.t - margin, i: startAt.i }) > 0) return refuse("START_MARGIN_TOO_SMALL", true);

  if (expiry === "off") return refuse("PREIMAGE_EXPIRY_OFF", false);
  if (nowSeconds - startAt.t >= expiry - margin) return refuse("START_TOO_OLD_FOR_IMAGES", true);
  return { ok: true };
}
