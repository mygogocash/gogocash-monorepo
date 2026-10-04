/**
 * D4-P storage-impact check (#3014): a read-only record of what turning change
 * stream pre- and post-images on costs in storage, for plan §7.6's "collMod
 * storage impact". Run it once before `images-on` (the default, the baseline)
 * and once with `--post-apply` after `images-on` and a sample of writes; the
 * difference between the two records is the impact.
 *
 * Every figure is a size in bytes or a count, from the sources of the
 * g5-runbook §4 worksheet, and the check sends reads only:
 * - `replSetGetStatus` on admin, for the member count: every figure below is
 *   the connected member's (the primary), and each member has its own oplog.
 * - `serverStatus` on admin: `changeStreamPreImages` `numDocs`, `totalBytes`
 *   (the worksheet's `P_now`) and `storageSize`, the totals the server keeps
 *   for `config.system.preimages` across every database, so no pre-image is
 *   ever read.
 * - `dbStats` on the target: `fsTotalSize` (`V`), `fsUsedSize` (`U`), the
 *   headroom between them (`H = V - U`) and the target's `dataSize`.
 * - `oplogStorageRead()` on local: the oplog's `size` (`O_now`), `maxSize`
 *   (`O_max`) and `storageSize`.
 * - `listCollectionsRead()` on the target, with the images steps' skips, then
 *   one `$collStats` per regular collection, projected to its document count,
 *   `size`, `avgObjSize` (the worksheet's `s`) and `storageSize`.
 *
 * The verdict says whether a run is the record it claims to be, not whether
 * the impact is acceptable: an alert threshold needs the largest bulk
 * script's dry run and a founder margin (the worksheet's `N`, `e` and `M`),
 * which no read supplies. A baseline PASSes when no regular collection in the
 * target has images yet, so it was taken before images-on there; a
 * `--post-apply` run PASSes when every one has them, so it measures images-on
 * on the whole database. Notes, which never change the verdict, flag an oplog
 * at or above its configured maximum (the oplog size change between two runs
 * is then not the bytes written, and the worksheet measures `e` only below
 * `O_max`) and a post-apply run with no pre-image stored yet. Any reply the
 * check cannot read halts it (exit 1) rather than report a guess.
 */

import { SERVER_READ_MAX_TIME_MS, oplogStorageRead } from "../commands.ts";
import type { CheckContext, CheckStep, CheckVerdict, CommandDocument, CommandReply, Counts } from "../types.ts";
import { listEligibleCollections } from "./images.ts";

const STEP_ID = "preimage-storage";

export interface PreimageStorageCollection {
  name: string;
  images_enabled: boolean;
  documents: number;
  /** `storageStats.size`: the documents' uncompressed bytes. */
  data_bytes: number;
  /** `storageStats.avgObjSize`, the worksheet's `s`; 0 for an empty collection. */
  avg_obj_bytes: number;
  /** `storageStats.storageSize`: bytes on disk, excluding indexes. */
  storage_bytes: number;
}

export interface PreimageStorageReport {
  /** Members in the replica set. The oplog and filesystem figures are the connected member's only. */
  replica_set_members: number;
  /** `baseline`, the default, is the run before images-on; `post-apply` is the run after it and a sample of writes. */
  mode: "baseline" | "post-apply";
  filesystem: {
    /** `dbStats().fsTotalSize`, the worksheet's `V`. */
    total_bytes: number;
    /** `dbStats().fsUsedSize`, the worksheet's `U`. */
    used_bytes: number;
    /** `V - U`, the worksheet's headroom `H`. */
    headroom_bytes: number;
  };
  oplog: {
    /** `storageStats.size`, the worksheet's `O_now`. */
    size_bytes: number;
    /** `storageStats.maxSize`, the worksheet's `O_max`. */
    max_size_bytes: number;
    /** `storageStats.storageSize`: bytes on disk. */
    storage_bytes: number;
    /** The oplog is below its configured maximum, so the size change between two runs is the bytes written. */
    below_max: boolean;
  };
  /** The server's `config.system.preimages` totals, for every database, from serverStatus. */
  pre_images: {
    documents: number;
    /** `totalBytes`, the worksheet's `P_now`. */
    total_bytes: number;
    storage_bytes: number;
  };
  database: {
    /** The database OPS_RUN_MONGO_URI names. */
    name: string;
    /** `dbStats().dataSize`. */
    data_bytes: number;
    /** Regular collections, after the system, view and time-series skips. */
    eligible: number;
    /** Eligible collections with pre- and post-images enabled. */
    with_images: number;
  };
  /** One entry per eligible collection, in code-unit order of name. */
  collections: PreimageStorageCollection[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Code-unit order, never locale order: the report is hashed into the digest. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** A size or count the server reported, rounded down to whole bytes. Anything else halts the check. */
function wholeNumber(value: unknown, what: string): number {
  if (typeof value !== "number" || value < 0 || !Number.isSafeInteger(Math.floor(value))) {
    throw new Error(`${what} is not a non-negative number; the ${STEP_ID} check halts.`);
  }
  return Math.floor(value);
}

/** The one row an aggregate returned in a closed first batch. Halts on anything else. */
function singleRow(reply: CommandReply, what: string): Record<string, unknown> {
  const cursor = asRecord(reply.cursor);
  const batch = cursor?.firstBatch;
  if (!Array.isArray(batch) || batch.length !== 1 || String(cursor?.id) !== "0") {
    throw new Error(`${what} did not return exactly one row; the ${STEP_ID} check halts.`);
  }
  const row = asRecord(batch[0]);
  if (row === undefined) throw new Error(`${what} returned a row that is not a document; the ${STEP_ID} check halts.`);
  return row;
}

/**
 * One collection's sizes. `$collStats` alone would also return the host name
 * and every WiredTiger statistic; the `$project` keeps four numbers. An
 * aggregate on the target is an allowlisted read, so this needs no guard entry.
 */
function collectionStorageRead(collection: string): CommandDocument {
  return {
    aggregate: collection,
    pipeline: [
      { $collStats: { storageStats: {} } },
      {
        $project: {
          _id: 0,
          count: "$storageStats.count",
          size: "$storageStats.size",
          avgObjSize: "$storageStats.avgObjSize",
          storageSize: "$storageStats.storageSize",
        },
      },
    ],
    cursor: {},
    maxTimeMS: SERVER_READ_MAX_TIME_MS,
  };
}

async function collectionSizes(ctx: CheckContext, name: string, imagesEnabled: boolean): Promise<PreimageStorageCollection> {
  const ns = `${ctx.database}.${name}`;
  const row = singleRow(await ctx.db.command("target", collectionStorageRead(name)), `$collStats on ${ns}`);
  const documents = wholeNumber(row.count, `${ns} storageStats.count`);
  return {
    name,
    images_enabled: imagesEnabled,
    documents,
    data_bytes: wholeNumber(row.size, `${ns} storageStats.size`),
    // The server leaves avgObjSize out for an empty collection.
    avg_obj_bytes: documents === 0 && row.avgObjSize === undefined ? 0 : wholeNumber(row.avgObjSize, `${ns} storageStats.avgObjSize`),
    storage_bytes: wholeNumber(row.storageSize, `${ns} storageStats.storageSize`),
  };
}

export const preimageStorage: CheckStep<PreimageStorageReport> = {
  kind: "check",
  id: STEP_ID,
  version: 1,
  summary:
    "D4-P storage-impact record, read-only: pre-image totals (serverStatus), oplog size and maximum ($collStats on local.oplog.rs), filesystem headroom (dbStats) and each regular collection's sizes and avgObjSize ($collStats); run it before images-on, then with --post-apply after it and a sample of writes.",
  acceptsPostApply: true,

  async plan(ctx: CheckContext): Promise<PreimageStorageReport> {
    const members = (await ctx.db.command("admin", { replSetGetStatus: 1 })).members;
    if (!Array.isArray(members)) {
      throw new Error(`replSetGetStatus returned no members; the ${STEP_ID} check needs a replica set.`);
    }

    const images = asRecord((await ctx.db.command("admin", { serverStatus: 1 })).changeStreamPreImages);
    if (images === undefined) {
      throw new Error(`serverStatus has no changeStreamPreImages section; the ${STEP_ID} check halts.`);
    }
    const preImages = {
      documents: wholeNumber(images.numDocs, "serverStatus changeStreamPreImages.numDocs"),
      total_bytes: wholeNumber(images.totalBytes, "serverStatus changeStreamPreImages.totalBytes"),
      storage_bytes: wholeNumber(images.storageSize, "serverStatus changeStreamPreImages.storageSize"),
    };

    const stats = await ctx.db.command("target", { dbStats: 1 });
    const totalBytes = wholeNumber(stats.fsTotalSize, "dbStats fsTotalSize");
    const usedBytes = wholeNumber(stats.fsUsedSize, "dbStats fsUsedSize");
    // dbStats answers 0 for both on a database with no storage yet (8.0.28),
    // which would record a volume with no headroom rather than no reading.
    if (totalBytes === 0) {
      throw new Error(`dbStats reports a filesystem of 0 bytes, so the target database has no storage yet; the ${STEP_ID} check halts.`);
    }
    if (usedBytes > totalBytes) {
      throw new Error(`dbStats reports more bytes used than the filesystem holds; the ${STEP_ID} check halts.`);
    }
    const dataBytes = wholeNumber(stats.dataSize, "dbStats dataSize");

    const oplogRow = singleRow(await ctx.db.command("local", oplogStorageRead()), "$collStats on local.oplog.rs");
    const oplogSize = wholeNumber(oplogRow.size, "local.oplog.rs storageStats.size");
    const oplogMax = wholeNumber(oplogRow.maxSize, "local.oplog.rs storageStats.maxSize");

    const eligible = [...(await listEligibleCollections(ctx))].sort((a, b) => compareCodeUnits(a.name, b.name));
    const collections: PreimageStorageCollection[] = [];
    for (const collection of eligible) collections.push(await collectionSizes(ctx, collection.name, collection.enabled));

    return {
      replica_set_members: members.length,
      mode: ctx.postApply ? "post-apply" : "baseline",
      filesystem: { total_bytes: totalBytes, used_bytes: usedBytes, headroom_bytes: totalBytes - usedBytes },
      oplog: {
        size_bytes: oplogSize,
        max_size_bytes: oplogMax,
        storage_bytes: wholeNumber(oplogRow.storageSize, "local.oplog.rs storageStats.storageSize"),
        below_max: oplogSize < oplogMax,
      },
      pre_images: preImages,
      database: {
        name: ctx.database,
        data_bytes: dataBytes,
        eligible: collections.length,
        with_images: collections.filter((collection) => collection.images_enabled).length,
      },
      collections,
    };
  },

  evaluate(report: PreimageStorageReport): CheckVerdict {
    const reasons: string[] = [];
    const notes: string[] = [];
    const database = report.database.name;
    if (report.mode === "baseline") {
      for (const collection of report.collections.filter((entry) => entry.images_enabled)) {
        reasons.push(
          `${database}.${collection.name} already has changeStreamPreAndPostImages enabled, so this run is not a baseline from before images-on.`,
        );
      }
      if (reasons.length > 0) notes.push("a baseline is taken before images-on; to record the state after it, run with --post-apply.");
    } else {
      for (const collection of report.collections.filter((entry) => !entry.images_enabled)) {
        reasons.push(
          `${database}.${collection.name} does not have changeStreamPreAndPostImages enabled, so this run does not measure images-on on the whole database.`,
        );
      }
      if (report.pre_images.documents === 0) {
        notes.push(
          "no pre-image is stored yet, so the pre-image figures show no impact: run a sample of updates, replaces or deletes after images-on, then this check again.",
        );
      }
    }
    if (!report.oplog.below_max) {
      notes.push(
        `the oplog is ${report.oplog.size_bytes} bytes against a configured maximum of ${report.oplog.max_size_bytes}, so its size change between two runs is not the bytes written; the g5-runbook measures e only while the oplog is below O_max.`,
      );
    }
    return { ok: reasons.length === 0, reasons, notes };
  },

  counts(report: PreimageStorageReport): Counts {
    return {
      replica_set_members: report.replica_set_members,
      post_apply_mode: report.mode === "post-apply" ? 1 : 0,
      fs_total_bytes: report.filesystem.total_bytes,
      fs_used_bytes: report.filesystem.used_bytes,
      fs_headroom_bytes: report.filesystem.headroom_bytes,
      oplog_size_bytes: report.oplog.size_bytes,
      oplog_max_size_bytes: report.oplog.max_size_bytes,
      oplog_storage_bytes: report.oplog.storage_bytes,
      oplog_at_or_above_max: report.oplog.below_max ? 0 : 1,
      pre_images_documents: report.pre_images.documents,
      pre_images_bytes: report.pre_images.total_bytes,
      pre_images_storage_bytes: report.pre_images.storage_bytes,
      database_data_bytes: report.database.data_bytes,
      collections_eligible: report.database.eligible,
      collections_with_images: report.database.with_images,
    };
  },
};
