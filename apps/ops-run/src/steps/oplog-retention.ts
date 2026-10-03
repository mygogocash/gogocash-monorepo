/**
 * G5 retention horizon: keep at least 72 hours of oplog and expire change
 * stream pre- and post-images after 259200 seconds (72 hours).
 *
 * Read sources, verified against a throwaway mongod 8.0.28 replica set:
 * - `serverStatus().oplogTruncation.oplogMinRetentionHours` is the value in
 *   effect now. It is absent when the minimum is 0 (no minimum), reports the
 *   `--oplogMinRetentionHours` startup value, and changes immediately after
 *   `replSetResizeOplog`.
 * - `getCmdLineOpts().parsed.storage.oplogMinRetentionHours` is the startup
 *   flag only. `replSetResizeOplog` does not change it, and the runtime value
 *   falls back to it on the next restart, which is why the plan reports it and
 *   why making 72 survive a restart stays a founder step (plan G5).
 *
 * `replSetResizeOplog` only changes the member it runs on, so the step halts on
 * a replica set with more than one member instead of reporting a cluster-wide
 * change it did not make.
 */

import type { CommandReply, Counts, Step, StepContext, VerifyResult } from "../types.ts";

/** The G5 targets, shared with the read-only oplog-window check. */
export const TARGET_MIN_RETENTION_HOURS = 72;
export const TARGET_IMAGES_EXPIRE_AFTER_SECONDS = 259200;

export type OplogRetentionChange =
  | { setting: "oplogMinRetentionHours"; from: number; to: number }
  | { setting: "changeStreamOptions.preAndPostImages.expireAfterSeconds"; from: number | "off"; to: number };

export interface OplogRetentionPlan {
  /** The minimum oplog retention in effect now, in hours (0 means none). */
  min_retention_hours: number;
  /** The `--oplogMinRetentionHours` startup value the server reverts to on restart (0 when unset). */
  startup_min_retention_hours: number;
  /** Pre- and post-image expiry in seconds, or "off" when images expire only with the oplog. */
  images_expire_after_seconds: number | "off";
  /** Settings that differ from the G5 target, in apply order. */
  changes: OplogRetentionChange[];
}

interface RetentionState {
  minRetentionHours: number;
  startupMinRetentionHours: number;
  imagesExpireAfterSeconds: number | "off";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Absent means the server default of 0. The server accepts fractional hours,
 * but ledger counts are whole numbers, so a fractional value halts the step for
 * a person to look at rather than being rounded into the record.
 */
function hoursField(value: unknown, field: string, stepId: string): number {
  if (value === undefined) return 0;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error(`${field} is not a whole number of hours; the ${stepId} step halts.`);
}

/*
 * Parsers for the three G5 settings, shared with the oplog-window check so
 * both read them the same way. `stepId` names the step in the halt message.
 */

/** The minimum retention in effect now, from a `serverStatus` reply. */
export function minRetentionHoursFrom(server: CommandReply, stepId: string): number {
  const truncation = asRecord(server.oplogTruncation);
  if (!truncation) {
    throw new Error(`serverStatus has no oplogTruncation section; the ${stepId} step halts.`);
  }
  return hoursField(truncation.oplogMinRetentionHours, "serverStatus.oplogTruncation.oplogMinRetentionHours", stepId);
}

/** The `--oplogMinRetentionHours` startup value, from a `getCmdLineOpts` reply. */
export function startupMinRetentionHoursFrom(cmdLine: CommandReply, stepId: string): number {
  const storage = asRecord(asRecord(cmdLine.parsed)?.storage);
  return hoursField(storage?.oplogMinRetentionHours, "getCmdLineOpts.parsed.storage.oplogMinRetentionHours", stepId);
}

/** Pre- and post-image expiry, from a `getClusterParameter: "changeStreamOptions"` reply. */
export function imagesExpireAfterSecondsFrom(cluster: CommandReply, stepId: string): number | "off" {
  const parameters = cluster.clusterParameters;
  const changeStreamOptions = Array.isArray(parameters)
    ? parameters.map(asRecord).find((parameter) => parameter?._id === "changeStreamOptions")
    : undefined;
  const expire = asRecord(changeStreamOptions?.preAndPostImages)?.expireAfterSeconds;
  if (expire !== "off" && !(typeof expire === "number" && Number.isSafeInteger(expire) && expire > 0)) {
    throw new Error(
      `changeStreamOptions.preAndPostImages.expireAfterSeconds is neither "off" nor a positive integer; the ${stepId} step halts.`,
    );
  }
  return expire;
}

const STEP_ID = "oplog-retention";

async function readState(ctx: StepContext): Promise<RetentionState> {
  const status = await ctx.db.command("admin", { replSetGetStatus: 1 });
  const members = status.members;
  if (!Array.isArray(members)) {
    throw new Error("replSetGetStatus returned no members; the oplog-retention step needs a replica set.");
  }
  if (members.length !== 1) {
    throw new Error(
      `The replica set has ${members.length} members; replSetResizeOplog changes only the member it runs on, so the oplog-retention step supports a single-member set only.`,
    );
  }

  const minRetentionHours = minRetentionHoursFrom(await ctx.db.command("admin", { serverStatus: 1 }), STEP_ID);
  const startupMinRetentionHours = startupMinRetentionHoursFrom(
    await ctx.db.command("admin", { getCmdLineOpts: 1 }),
    STEP_ID,
  );
  const imagesExpireAfterSeconds = imagesExpireAfterSecondsFrom(
    await ctx.db.command("admin", { getClusterParameter: "changeStreamOptions" }),
    STEP_ID,
  );
  return { minRetentionHours, startupMinRetentionHours, imagesExpireAfterSeconds };
}

export const oplogRetention: Step<OplogRetentionPlan> = {
  id: STEP_ID,
  version: 1,
  summary: `G5: set the oplog minimum retention to ${TARGET_MIN_RETENTION_HOURS} h (replSetResizeOplog) and pre/post-image expiry to ${TARGET_IMAGES_EXPIRE_AFTER_SECONDS} s (setClusterParameter).`,

  async plan(ctx: StepContext): Promise<OplogRetentionPlan> {
    const state = await readState(ctx);
    const changes: OplogRetentionChange[] = [];
    if (state.minRetentionHours !== TARGET_MIN_RETENTION_HOURS) {
      changes.push({
        setting: "oplogMinRetentionHours",
        from: state.minRetentionHours,
        to: TARGET_MIN_RETENTION_HOURS,
      });
    }
    if (state.imagesExpireAfterSeconds !== TARGET_IMAGES_EXPIRE_AFTER_SECONDS) {
      changes.push({
        setting: "changeStreamOptions.preAndPostImages.expireAfterSeconds",
        from: state.imagesExpireAfterSeconds,
        to: TARGET_IMAGES_EXPIRE_AFTER_SECONDS,
      });
    }
    return {
      min_retention_hours: state.minRetentionHours,
      startup_min_retention_hours: state.startupMinRetentionHours,
      images_expire_after_seconds: state.imagesExpireAfterSeconds,
      changes,
    };
  },

  async apply(ctx: StepContext, plan: OplogRetentionPlan): Promise<void> {
    for (const change of plan.changes) {
      if (change.setting === "oplogMinRetentionHours") {
        await ctx.db.command("admin", { replSetResizeOplog: 1, minRetentionHours: change.to });
      } else {
        await ctx.db.command("admin", {
          setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: change.to } } },
        });
      }
    }
  },

  async verify(ctx: StepContext): Promise<VerifyResult> {
    const state = await readState(ctx);
    const reasons: string[] = [];
    if (state.minRetentionHours !== TARGET_MIN_RETENTION_HOURS) {
      reasons.push(
        `serverStatus.oplogTruncation.oplogMinRetentionHours is ${state.minRetentionHours}, expected ${TARGET_MIN_RETENTION_HOURS}.`,
      );
    }
    if (state.imagesExpireAfterSeconds !== TARGET_IMAGES_EXPIRE_AFTER_SECONDS) {
      reasons.push(
        `changeStreamOptions.preAndPostImages.expireAfterSeconds is ${state.imagesExpireAfterSeconds}, expected ${TARGET_IMAGES_EXPIRE_AFTER_SECONDS}.`,
      );
    }
    return { ok: reasons.length === 0, reasons };
  },

  counts(plan: OplogRetentionPlan): Counts {
    // Counts are non-negative integers, so "off" is a flag rather than a
    // sentinel number that a reader could mistake for an expiry of 0 seconds.
    const expiry = plan.images_expire_after_seconds;
    return {
      oplog_min_retention_hours: plan.min_retention_hours,
      startup_oplog_min_retention_hours: plan.startup_min_retention_hours,
      images_expiry_off: expiry === "off" ? 1 : 0,
      images_expire_after_seconds: expiry === "off" ? 0 : expiry,
      settings_to_change: plan.changes.length,
    };
  },
};
