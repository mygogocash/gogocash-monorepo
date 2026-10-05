/**
 * Probe 4 (plan §14.2-A.4, for the §7 stream options): a change event over
 * 16 MiB arrives as `$changeStreamSplitLargeEvent` fragments that reassemble
 * byte-exactly.
 *
 * WORKLOAD. The spend-import job shapes, on a collection with
 * changeStreamPreAndPostImages enabled by collMod (what ops-run `images-on`
 * does):
 *   insert  a failed job with a 12 MiB payload (SPEND_MAX_UPLOAD_BYTES);
 *   reset   the failed-job reset (spend-import.service.ts), which $sets a new
 *           12 MiB payload: updatedFields.payload (12 MiB) plus the
 *           post-image (12 MiB) is ≈ 24 MiB, so it must split;
 *   claim   the drain claim ($set status/started_at, $inc attempts): a
 *           ≈ 12 MiB post-image and a tiny delta, which must not split.
 * Streams use fullDocument 'whenAvailable', fullDocumentBeforeChange 'off',
 * showExpandedEvents and the split stage last, as plan §7 specifies.
 *
 * PASS. The reset arrives as >= 2 contiguous fragments that reassemble, and
 * the payload in updatedFields and in fullDocument has the written SHA-256;
 * the claim arrives whole with its post-image.
 *
 * NEGATIVE CONTROL. The same stream without the split stage fails with
 * BSONObjectTooLarge, which proves the reset event exceeds 16 MiB. The
 * payload labels come from the two SHA-256 comparisons alone
 * (match / absent / mismatch); the fragment count is its own variant field.
 *
 * VARIANT. The reset and claim shapes, and the top-level field names of the
 * reset's first fragment and of its later fragments, as an enum
 * (analyze.mjs `fieldEnum`), so "only fragment 1 carries ns" is recorded,
 * not inferred.
 *
 * Payload bytes are random, compared by SHA-256 only and never printed.
 */
import { createHash, randomBytes } from "node:crypto";
import { Binary, ObjectId } from "mongodb";

import { fieldEnum, reassembleSplit, shaLabel } from "./analyze.mjs";


const SPEND_MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const STREAM_OPTIONS = {
  fullDocument: "whenAvailable",
  fullDocumentBeforeChange: "off",
  showExpandedEvents: true,
};

const bytesOf = (value) => (value?.buffer ? Buffer.from(value.buffer) : null);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function run(ctx) {
  const { db } = ctx;
  await db.createCollection("p4_spend_jobs");
  await db.command({ collMod: "p4_spend_jobs", changeStreamPreAndPostImages: { enabled: true } });
  const [info] = await db.listCollections({ name: "p4_spend_jobs" }).toArray();
  const imagesOn = info?.options?.changeStreamPreAndPostImages?.enabled === true;
  const jobs = db.collection("p4_spend_jobs");

  const first = randomBytes(SPEND_MAX_UPLOAD_BYTES);
  const second = randomBytes(SPEND_MAX_UPLOAD_BYTES);
  const secondSha = sha256(second);
  const jobId = new ObjectId();

  const start = await ctx.marker("p4-start");
  await jobs.insertOne({
    _id: jobId,
    user_id: new ObjectId(),
    mapper: null,
    import_hash: "synthetic",
    status: "failed",
    error_code: "SYNTHETIC",
    payload: new Binary(first),
    filename: "import.csv",
    attempts: 1,
  });
  // The failed-job reset (spend-import.service.ts findOneAndUpdate on a failed job).
  await jobs.updateOne(
    { _id: jobId, status: "failed" },
    {
      $set: {
        mapper: null,
        status: "queued",
        error_code: null,
        payload: new Binary(second),
        filename: "import.csv",
        parsed_sum_minor: 0,
        file_sum_minor: 0,
        row_ok: 0,
        row_reject: 0,
        started_at: null,
        finished_at: null,
        attempts: 0,
      },
    },
  );
  // The drain claim.
  await jobs.updateOne(
    { _id: jobId, status: "queued" },
    { $set: { status: "running", started_at: new Date() }, $inc: { attempts: 1 } },
  );
  const end = await ctx.marker("p4-end");

  // Split stream: collect consecutive fragments, reassemble, hash, drop.
  // Only fragment 1 carries ns, operationType and documentKey; later
  // fragments carry _id, splitEvent and the remaining fields, so a consumer
  // must reassemble before it can route by namespace.
  const updates = [];
  let pending = [];
  let pendingSeqs = [];
  let fragmentsContiguous = true;
  let laterFragmentsWithNs = 0;
  const firstFragmentFields = new Set();
  const laterFragmentFields = new Set();
  const inspect = (raw, meta) => {
    const ours = meta.split
      ? meta.split.fragment === 1
        ? meta.coll === "p4_spend_jobs"
        : pending.length > 0
      : meta.coll === "p4_spend_jobs";
    if (!ours) {
      if (pending.length > 0) fragmentsContiguous = false;
      return;
    }
    if (meta.split) {
      if (meta.split.fragment > 1 && meta.coll !== null) laterFragmentsWithNs += 1;
      for (const field of meta.fields) {
        (meta.split.fragment === 1 ? firstFragmentFields : laterFragmentFields).add(field);
      }
      pending.push(raw);
      pendingSeqs.push(meta.seq);
      if (meta.split.fragment !== meta.split.of) return;
      const result = reassembleSplit(pending);
      const contiguous = pendingSeqs.every((seq, index) => index === 0 || seq === pendingSeqs[index - 1] + 1);
      updates.push({
        op: result.event?.operationType ?? null,
        fragments: pending.length,
        reassembled: result.ok,
        contiguous,
        updatedSha: result.ok ? sha256Of(result.event.updateDescription?.updatedFields?.payload) : null,
        postImageSha: result.ok ? sha256Of(result.event.fullDocument?.payload) : null,
        updatedFields: result.ok ? Object.keys(result.event.updateDescription?.updatedFields ?? {}).length : 0,
      });
      pending = [];
      pendingSeqs = [];
      return;
    }
    if (pending.length > 0) fragmentsContiguous = false;
    updates.push({
      op: raw.operationType,
      fragments: 1,
      reassembled: true,
      contiguous: true,
      updatedSha: sha256Of(raw.updateDescription?.updatedFields?.payload),
      postImageSha: sha256Of(raw.fullDocument?.payload),
      updatedFields: Object.keys(raw.updateDescription?.updatedFields ?? {}).length,
    });
  };
  const split = await ctx.capture({
    start: start.ts,
    until: (meta) => ctx.isMarker(meta, end),
    options: STREAM_OPTIONS,
    tail: [{ $changeStreamSplitLargeEvent: {} }],
    batchSize: 1,
    inspect,
  });
  const afterSplit = ctx.maxRssMiB();

  // Negative control: no split stage.
  const unsplit = await ctx.capture({
    start: start.ts,
    until: (meta) => ctx.isMarker(meta, end),
    options: STREAM_OPTIONS,
    batchSize: 1,
  });

  const [insert, reset, claim] = updates;
  const resetOk =
    reset?.op === "update" &&
    reset.fragments >= 2 &&
    reset.reassembled &&
    reset.contiguous &&
    reset.updatedSha === secondSha &&
    reset.postImageSha === secondSha;
  const claimOk =
    claim?.op === "update" &&
    claim.fragments === 1 &&
    claim.postImageSha === secondSha &&
    claim.updatedFields === 3;
  const tooLarge = typeof unsplit.error === "string" && unsplit.error.startsWith("BSONObjectTooLarge");
  const ok =
    imagesOn &&
    !split.error &&
    insert?.op === "insert" &&
    resetOk &&
    claimOk &&
    fragmentsContiguous &&
    tooLarge;
  return {
    status: ok ? "PASS" : "FAIL",
    variant: `reset-shape=${reset ? `${reset.fragments}-fragments` : "missing"}, claim-shape=${
      claim ? (claim.fragments === 1 ? "unsplit" : `${claim.fragments}-fragments`) : "missing"
    }, post-image=${claim?.postImageSha ? "present" : "absent"}, ns-on-later-fragments=${
      laterFragmentsWithNs > 0 ? "yes" : "no"
    }; fragment-1-fields=${fieldEnum([...firstFragmentFields])}; later-fragment-fields=${fieldEnum([
      ...laterFragmentFields,
    ])}`,
    control: `no-split-stage=${unsplit.error ?? "no-error"}; updated-sha=${shaLabel(
      reset?.updatedSha,
      secondSha,
    )}, post-image-sha=${shaLabel(reset?.postImageSha, secondSha)}; images-option=${imagesOn ? "on" : "off"}${
      split.error ? `; split-stream error=${split.error}` : ""
    }`,
    observed: {
      payloadMiB: SPEND_MAX_UPLOAD_BYTES / (1024 * 1024),
      resetFragments: reset?.fragments ?? 0,
      claimFragments: claim?.fragments ?? 0,
      eventsBeforeError: unsplit.events.filter((meta) => meta.coll === "p4_spend_jobs").length,
      maxRssMiBAfterSplitStream: afterSplit,
      maxRssMiB: ctx.maxRssMiB(),
    },
  };
}

function sha256Of(value) {
  const bytes = bytesOf(value);
  return bytes ? sha256(bytes) : null;
}

export default { probe: 4, name: "split-large-event", run };
