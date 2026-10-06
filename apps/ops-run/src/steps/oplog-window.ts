/**
 * G5 window check (#3013): a read-only report of the retention horizon that
 * `oplog-retention` sets, for the weekly G5 record and for D4-P on preview.
 *
 * It sends seven reads and nothing else: `replSetGetStatus`, `serverStatus`,
 * `getCmdLineOpts` and `getClusterParameter` on admin, parsed exactly as
 * `oplog-retention` parses them, then the timestamp-only reads that
 * `commands.ts` allows on the server's own databases: the first and last
 * `local.oplog.rs` entry and the oldest `config.system.preimages` entry. Every
 * number it reports is a duration or a count, never a document value.
 *
 * Two verdicts, both always reported:
 * - `config`: the minimum retention in effect is at least 72 h, and pre-image
 *   `expireAfterSeconds` is exactly 259200, the value `oplog-retention` sets.
 *   Below it, pre-images can expire before 72 h; above it or "off", they are
 *   kept longer than the 72 h the plan discloses.
 * - `window`: the observed oplog window (newest minus oldest entry) is at
 *   least 72 h. This is plan G5's weekly record, `timeDiffHours >= 72` at the
 *   weekly peak.
 *
 * The configuration does not stand in for the window. A minimum retention
 * stops truncation from the moment it takes effect, but entries an oplog
 * capped by size had already truncated are gone, so the window can stay short
 * for up to 72 h after the apply, and the check cannot tell a young oplog from
 * a truncated one. So the default run, the weekly record, needs both
 * verdicts. `--post-apply`, for runs while the window verdict still fails
 * after `oplog-retention`, needs `config` alone and says so in its output.
 *
 * The oldest pre-image age and `reverts_on_restart` (the minimum in effect is
 * above the startup flag, so a restart lowers it) are reported, not judged.
 * The pre-image read is a collection scan bounded by maxTimeMS; when the
 * server stops it there (code 50), the age is null and `oldest_age_timed_out`
 * is true, and both verdicts stand, so a slow scan at the weekly peak never
 * costs the record. Any other error halts the check. The figures are those of
 * the member the driver reads, the primary; on a set with more than one
 * member, each member has its own oplog.
 */

import { SERVER_READ_MAX_TIME_MS, oldestPreImageRead, oplogEdgeRead } from "../commands.ts";
import type { CheckContext, CheckStep, CheckVerdict, CommandReply, Counts } from "../types.ts";
import {
  TARGET_IMAGES_EXPIRE_AFTER_SECONDS,
  TARGET_MIN_RETENTION_HOURS,
  imagesExpireAfterSecondsFrom,
  minRetentionHoursFrom,
  startupMinRetentionHoursFrom,
} from "./oplog-retention.ts";

const STEP_ID = "oplog-window";
const TARGET_WINDOW_SECONDS = TARGET_MIN_RETENTION_HOURS * 3600;
/** The server's MaxTimeMSExpired code. */
const MAX_TIME_MS_EXPIRED = 50;

type Result = "PASS" | "FAIL";
type Verdict = "config" | "window";

export interface OplogWindowReport {
  /** Members in the replica set. The oplog figures are the connected member's only. */
  replica_set_members: number;
  /** `weekly`, the default, is the G5 record; `post-apply` is the run straight after `oplog-retention`. */
  mode: "weekly" | "post-apply";
  /** The verdicts `result` rests on: both for the weekly record, `config` alone after an apply. */
  requires: Verdict[];
  oplog: {
    /** Newest minus oldest oplog entry, in whole seconds. */
    window_seconds: number;
    /** The same window in hours, rounded down to 0.01 h so it never rounds up to the target. */
    window_hours: number;
    /** The minimum retention in effect now (serverStatus), in hours; 0 means none. */
    min_retention_hours: number;
    /** The `--oplogMinRetentionHours` startup value the server reverts to on restart. */
    startup_min_retention_hours: number;
    /** The minimum in effect is above the startup value, so a restart lowers it. */
    reverts_on_restart: boolean;
  };
  pre_images: {
    /** `changeStreamOptions.preAndPostImages.expireAfterSeconds`, or "off". */
    expire_after_seconds: number | "off";
    /** Age of the oldest pre-image against the server clock, in whole seconds; null when there are none or the read timed out. */
    oldest_age_seconds: number | null;
    /** The oldest pre-image read ran past its maxTimeMS, so the age is unknown. */
    oldest_age_timed_out: boolean;
  };
  verdicts: {
    /** Minimum retention in effect at least 72 h, and pre-image expiry exactly 259200 s. */
    config: Result;
    /** Observed oplog window at least 72 h. */
    window: Result;
  };
  /** PASS when every verdict in `requires` passes. */
  result: Result;
}

interface BsonTimestamp {
  readonly _bsontype: "Timestamp";
  /** Seconds since the epoch. */
  readonly t: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isTimestamp(value: unknown): value is BsonTimestamp {
  const record = asRecord(value);
  return record?._bsontype === "Timestamp" && typeof record.t === "number" && Number.isSafeInteger(record.t);
}

/**
 * The `ts` of the single entry a timestamp-only read returned, in seconds, or
 * null when the batch is empty. Only `ts` is read from the reply.
 */
function batchSeconds(reply: CommandReply, collection: string): number | null {
  const batch = asRecord(reply.cursor)?.firstBatch;
  if (!Array.isArray(batch) || batch.length > 1) {
    throw new Error(`${collection} did not return a single-entry batch; the ${STEP_ID} check halts.`);
  }
  if (batch.length === 0) return null;
  const ts = asRecord(batch[0])?.ts;
  if (!isTimestamp(ts)) throw new Error(`${collection} returned a ts that is not a BSON Timestamp; the ${STEP_ID} check halts.`);
  return ts.t;
}

async function oplogSeconds(ctx: CheckContext, order: 1 | -1): Promise<number> {
  const seconds = batchSeconds(await ctx.db.command("local", oplogEdgeRead(order)), "local.oplog.rs");
  if (seconds === null) throw new Error(`local.oplog.rs returned no entry; the ${STEP_ID} check halts.`);
  return seconds;
}

/** True only for the server stopping a read at its maxTimeMS; every other error halts the check. */
function isMaxTimeExpired(error: unknown): boolean {
  const record = asRecord(error);
  return record?.code === MAX_TIME_MS_EXPIRED && record.codeName === "MaxTimeMSExpired";
}

/** The oldest pre-image's ts in seconds, null when there are none, or "timed-out". */
async function oldestPreImageSeconds(ctx: CheckContext): Promise<number | null | "timed-out"> {
  let reply: CommandReply;
  try {
    reply = await ctx.db.command("config", oldestPreImageRead());
  } catch (error) {
    if (isMaxTimeExpired(error)) return "timed-out";
    throw error;
  }
  return batchSeconds(reply, "config.system.preimages");
}

export const oplogWindow: CheckStep<OplogWindowReport> = {
  kind: "check",
  id: STEP_ID,
  version: 1,
  summary: `G5 check, read-only: config (minimum retention >= ${TARGET_MIN_RETENTION_HOURS} h, pre-image expiry ${TARGET_IMAGES_EXPIRE_AFTER_SECONDS} s) and window (observed oplog window >= ${TARGET_MIN_RETENTION_HOURS} h); the weekly record needs both, --post-apply needs config.`,
  acceptsPostApply: true,

  async plan(ctx: CheckContext): Promise<OplogWindowReport> {
    const members = (await ctx.db.command("admin", { replSetGetStatus: 1 })).members;
    if (!Array.isArray(members)) {
      throw new Error(`replSetGetStatus returned no members; the ${STEP_ID} check needs a replica set.`);
    }

    const server = await ctx.db.command("admin", { serverStatus: 1 });
    const minRetentionHours = minRetentionHoursFrom(server, STEP_ID);
    const localTime = server.localTime;
    if (!(localTime instanceof Date) || Number.isNaN(localTime.getTime())) {
      throw new Error(`serverStatus has no localTime; the ${STEP_ID} check halts.`);
    }
    const startupMinRetentionHours = startupMinRetentionHoursFrom(
      await ctx.db.command("admin", { getCmdLineOpts: 1 }),
      STEP_ID,
    );
    const expireAfterSeconds = imagesExpireAfterSecondsFrom(
      await ctx.db.command("admin", { getClusterParameter: "changeStreamOptions" }),
      STEP_ID,
    );

    const first = await oplogSeconds(ctx, 1);
    const last = await oplogSeconds(ctx, -1);
    if (last < first) throw new Error(`the newest oplog entry is older than the oldest; the ${STEP_ID} check halts.`);
    const windowSeconds = last - first;

    const oldestPreImage = await oldestPreImageSeconds(ctx);
    // A pre-image's ts comes from the cluster clock, which can run a moment
    // ahead of the wall clock, so a brand-new pre-image is age 0, not negative.
    const oldestAgeSeconds =
      typeof oldestPreImage === "number" ? Math.max(0, Math.floor(localTime.getTime() / 1000) - oldestPreImage) : null;

    const config: Result =
      minRetentionHours >= TARGET_MIN_RETENTION_HOURS && expireAfterSeconds === TARGET_IMAGES_EXPIRE_AFTER_SECONDS
        ? "PASS"
        : "FAIL";
    const window: Result = windowSeconds >= TARGET_WINDOW_SECONDS ? "PASS" : "FAIL";
    const verdicts = { config, window };
    const requires: Verdict[] = ctx.postApply ? ["config"] : ["config", "window"];

    return {
      replica_set_members: members.length,
      mode: ctx.postApply ? "post-apply" : "weekly",
      requires,
      oplog: {
        window_seconds: windowSeconds,
        window_hours: Math.floor(windowSeconds / 36) / 100,
        min_retention_hours: minRetentionHours,
        startup_min_retention_hours: startupMinRetentionHours,
        reverts_on_restart: minRetentionHours > startupMinRetentionHours,
      },
      pre_images: {
        expire_after_seconds: expireAfterSeconds,
        oldest_age_seconds: oldestAgeSeconds,
        oldest_age_timed_out: oldestPreImage === "timed-out",
      },
      verdicts,
      result: requires.every((verdict) => verdicts[verdict] === "PASS") ? "PASS" : "FAIL",
    };
  },

  evaluate(report: OplogWindowReport): CheckVerdict {
    const reasons: string[] = [];
    const notes: string[] = [];
    const { oplog, pre_images: images } = report;
    const required = (verdict: Verdict) => report.requires.includes(verdict);

    if (required("config") && report.verdicts.config === "FAIL") {
      if (oplog.min_retention_hours < TARGET_MIN_RETENTION_HOURS) {
        reasons.push(
          `the minimum oplog retention in effect is ${oplog.min_retention_hours} h; G5 needs at least ${TARGET_MIN_RETENTION_HOURS} h (oplog-retention sets it, and a restart reverts it to the startup value, ${oplog.startup_min_retention_hours} h).`,
        );
      }
      const expiry = images.expire_after_seconds;
      if (expiry === "off") {
        reasons.push(
          `pre-image expiry is off, so pre-images expire only with the oplog; G5 sets expireAfterSeconds to ${TARGET_IMAGES_EXPIRE_AFTER_SECONDS}.`,
        );
      } else if (expiry < TARGET_IMAGES_EXPIRE_AFTER_SECONDS) {
        reasons.push(
          `pre-image expireAfterSeconds is ${expiry}, below ${TARGET_IMAGES_EXPIRE_AFTER_SECONDS}: pre-images can expire before ${TARGET_MIN_RETENTION_HOURS} h.`,
        );
      } else if (expiry > TARGET_IMAGES_EXPIRE_AFTER_SECONDS) {
        reasons.push(
          `pre-image expireAfterSeconds is ${expiry}, above ${TARGET_IMAGES_EXPIRE_AFTER_SECONDS}: pre-images are kept longer than the ${TARGET_MIN_RETENTION_HOURS} h the plan discloses.`,
        );
      }
    }
    if (required("window") && report.verdicts.window === "FAIL") {
      reasons.push(
        `the oplog window is ${oplog.window_hours} h; the weekly G5 record needs an observed window of at least ${TARGET_MIN_RETENTION_HOURS} h. A minimum retention stops truncation from the moment it takes effect, but entries truncated before then are gone, so the window can stay short for up to 72 h after the apply. Until then, run with --post-apply to judge the configuration alone.`,
      );
    }
    if (report.mode === "post-apply") {
      notes.push(
        `post-apply: this ${report.result} rests on the configuration alone (the minimum retention in effect and pre-image expiry). The window verdict is ${report.verdicts.window} at ${oplog.window_hours} h, so this run is not the weekly G5 record.`,
      );
    }
    if (images.oldest_age_timed_out) {
      notes.push(
        `the oldest pre-image read ran past its maxTimeMS (${SERVER_READ_MAX_TIME_MS} ms), so its age is null; the age is reported, never judged.`,
      );
    }
    return { ok: report.result === "PASS", reasons, notes };
  },

  counts(report: OplogWindowReport): Counts {
    // Counts are non-negative integers, so "off", "no pre-images" and "timed
    // out" are flags rather than sentinel numbers a reader could mistake for
    // real values.
    const expiry = report.pre_images.expire_after_seconds;
    const age = report.pre_images.oldest_age_seconds;
    const timedOut = report.pre_images.oldest_age_timed_out;
    return {
      replica_set_members: report.replica_set_members,
      post_apply_mode: report.mode === "post-apply" ? 1 : 0,
      oplog_window_seconds: report.oplog.window_seconds,
      oplog_min_retention_hours: report.oplog.min_retention_hours,
      startup_oplog_min_retention_hours: report.oplog.startup_min_retention_hours,
      images_expiry_off: expiry === "off" ? 1 : 0,
      images_expire_after_seconds: expiry === "off" ? 0 : expiry,
      pre_images_none: age === null && !timedOut ? 1 : 0,
      oldest_pre_image_timed_out: timedOut ? 1 : 0,
      oldest_pre_image_age_seconds: age ?? 0,
      config_verdict_failed: report.verdicts.config === "FAIL" ? 1 : 0,
      window_verdict_failed: report.verdicts.window === "FAIL" ? 1 : 0,
    };
  },
};
