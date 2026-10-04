/**
 * #973 follow-up — retrofit retention and data minimisation onto the detection
 * events that already exist.
 *
 * The #973 fix added a TTL index and stopped writing observation fields on
 * unmatched rows, but both only govern NEW writes. A Mongo TTL index deletes
 * only documents that actually have the indexed field, and every row written
 * before the fix lacks `expires_at` — so the historical log of which apps a
 * member opened would survive forever, which is most of what the retention
 * obligation was about. This script closes that gap.
 *
 * ⚠️ THE RETENTION STAMP IS A DELETION. Setting
 * `expires_at = observed_at + 90 days` on a row observed more than 90 days ago
 * makes it immediately TTL-eligible, and Mongo's monitor removes it within about
 * a minute. That is the intended outcome, but it means APPLY permanently destroys
 * every detection event older than the window. The dry run reports that count
 * before you commit to it — read it.
 *
 * Redaction runs BEFORE the stamp on purpose: if you stop after step 1 you have
 * already minimised the surviving rows without arming a mass delete. The reverse
 * order would race the TTL monitor for no benefit.
 *
 * Run (dry run is the DEFAULT — the opposite of backfill-conversion-userid,
 * because that script populates a field while this one removes fields and arms a
 * delete):
 *
 *   npm run backfill:gototrack-detection-retention:dry     # counts only, writes nothing
 *   npm run backfill:gototrack-detection-retention:apply   # writes
 *
 * Flags: --apply, --dry-run, --skip-redaction, --skip-stamp.
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY — the
 * rollback for the redaction is that dump and nothing else.
 *
 * Idempotent: both filters exclude rows already in the target state, so a re-run
 * reports zero and changes nothing.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';
import {
  GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS,
  GototrackDetectionEvent,
  GototrackDetectionEventSchema,
} from '../src/gototrack/schemas/gototrack-detection-event.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

const RETENTION_MS =
  GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/**
 * The identifying observation fields. `package_name` is the app the member
 * opened; `url` and `notification_text` are the browser and notification
 * equivalents of the same datum. On an unmatched row none of them has a reader —
 * the collection's only consumer is the activation-evidence lookup, which filters
 * `matched: true`.
 */
export const OBSERVATION_FIELDS = [
  'package_name',
  'url',
  'notification_text',
] as const;

export type RetentionBackfillOptions = {
  apply: boolean;
  redactUnmatched: boolean;
  stampRetention: boolean;
};

export function parseRetentionBackfillOptions(
  argv: readonly string[],
): RetentionBackfillOptions {
  // `--dry-run` beats `--apply`: an operator who passes both is contradicting
  // themselves, and this script deletes, so ambiguity must not resolve to the
  // destructive reading.
  const apply = argv.includes('--apply') && !argv.includes('--dry-run');
  return {
    apply,
    redactUnmatched: !argv.includes('--skip-redaction'),
    stampRetention: !argv.includes('--skip-stamp'),
  };
}

/** Rows with no retention deadline — i.e. everything written before #973. */
export function retentionStampFilter() {
  return { expires_at: { $exists: false } } as const;
}

/**
 * Derives the deadline from the OBSERVATION, never from now: `$$NOW + 90d` would
 * silently grant every historical row a fresh 90 days, exempting exactly the rows
 * this script exists to expire. Falls back to `createdAt` because `observed_at`
 * is only required going forward, and a null deadline is ignored by the TTL index
 * — which would leave the row immortal.
 */
export function buildRetentionStampPipeline() {
  return [
    {
      $set: {
        expires_at: {
          $add: [{ $ifNull: ['$observed_at', '$createdAt'] }, RETENTION_MS],
        },
      },
    },
  ];
}

/** Rows observed before this instant are deleted by the TTL as soon as stamped. */
export function immediatelyExpiredBefore(now: Date): Date {
  return new Date(now.getTime() - RETENTION_MS);
}

/**
 * Unmatched rows that still carry an observation field. Scoped to
 * `matched: false` so the activation-evidence audit trail is never touched, and
 * to rows that still have something to remove so a re-run is a no-op and the
 * reported count stays meaningful.
 */
export function unmatchedRedactionFilter() {
  return {
    matched: false,
    $or: OBSERVATION_FIELDS.map((field) => ({ [field]: { $exists: true } })),
  };
}

export function buildUnmatchedRedactionUpdate() {
  return {
    $unset: Object.fromEntries(OBSERVATION_FIELDS.map((f) => [f, ''])),
  };
}

const log = (message: string) =>
  console.log(`[backfill-gototrack-detection-retention] ${message}`);

async function main() {
  const options = parseRetentionBackfillOptions(process.argv.slice(2));
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  log(
    options.apply ? 'mode: APPLY (writes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('backfill-gototrack-detection-retention'),
  );

  const DetectionEventModel = (mongoose.models[GototrackDetectionEvent.name] ??
    mongoose.model(
      GototrackDetectionEvent.name,
      GototrackDetectionEventSchema,
    )) as Model<GototrackDetectionEvent>;

  // Count first, unconditionally, so the operator sees the blast radius in both
  // modes and the APPLY log records what it was about to do.
  const now = new Date();
  const expiryCutoff = immediatelyExpiredBefore(now);
  const total = await DetectionEventModel.countDocuments({});
  const missingDeadline = await DetectionEventModel.countDocuments(
    retentionStampFilter(),
  );
  const willBeDeleted = await DetectionEventModel.countDocuments({
    ...retentionStampFilter(),
    $or: [
      { observed_at: { $lt: expiryCutoff } },
      {
        observed_at: { $exists: false },
        createdAt: { $lt: expiryCutoff },
      },
    ],
  });
  const redactable = await DetectionEventModel.countDocuments(
    unmatchedRedactionFilter(),
  );

  log(`retention window: ${GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS} days`);
  log(`documents total: ${total}`);
  log(`missing a retention deadline: ${missingDeadline}`);
  log(`unmatched rows still carrying observation fields: ${redactable}`);
  log(
    `⚠️  observed before ${expiryCutoff.toISOString()} — the TTL will DELETE ` +
      `these within ~1 minute of stamping: ${willBeDeleted}`,
  );
  log(
    `will survive with a countdown: ${Math.max(0, missingDeadline - willBeDeleted)}`,
  );

  if (!options.apply) {
    log(
      'dry run complete — nothing was written. Re-run with --apply to write.',
    );
    await mongoose.disconnect();
    return;
  }

  // Redact first: stopping here still minimises the surviving rows, and it has
  // not yet armed the delete.
  if (options.redactUnmatched) {
    const result = await DetectionEventModel.updateMany(
      unmatchedRedactionFilter(),
      buildUnmatchedRedactionUpdate(),
    );
    log(
      `redacted unmatched observation fields on ${result.modifiedCount} rows`,
    );
  } else {
    log('redaction skipped (--skip-redaction)');
  }

  if (options.stampRetention) {
    // One server-side updateMany with an aggregation pipeline — no cursor and no
    // per-document round trip, because the deadline is computed from each row's
    // own observed_at. Matters on a collection that has been accumulating one
    // row per foreground app switch.
    const result = await DetectionEventModel.updateMany(
      retentionStampFilter(),
      buildRetentionStampPipeline(),
    );
    log(`stamped a retention deadline on ${result.modifiedCount} rows`);
    log(
      'the TTL monitor sweeps about once a minute; already-expired rows will ' +
        'disappear shortly. Verify with a countDocuments after a few minutes.',
    );
  } else {
    log('retention stamp skipped (--skip-stamp)');
  }

  await mongoose.disconnect();
  log('done');
}

// Only run when executed directly, so the spec can import the pure helpers.
if (require.main === module) {
  main().catch((error) => {
    console.error('[backfill-gototrack-detection-retention] failed', error);
    process.exit(1);
  });
}
