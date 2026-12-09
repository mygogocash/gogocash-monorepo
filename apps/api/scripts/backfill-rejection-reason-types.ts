/**
 * #3131 — give stored rejected orders a `rejection_reason_type`.
 *
 * Ingest types a rejected order as it is written; orders rejected before that
 * have no type, and a re-read does not add one. Members are not waiting on
 * this (the member list types those rows on read); it fills the stored field
 * the team counts reasons from. See `src/involve/rejection-reason-backfill.ts`
 * for what is selected and how each write is guarded.
 *
 * Run (dry run is the DEFAULT; apply writes to money rows, one field only):
 *   npm run backfill:rejection-reason-types -w gogocash-api
 *   npm run backfill:rejection-reason-types -w gogocash-api -- --include-other
 *   npm run backfill:rejection-reason-types -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed),
 * --include-other (also re-type rows stored as `other`, after the team has
 * mapped notes), --confirm-target (required with --apply).
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */
import 'dotenv/config';
import mongoose, { Model } from 'mongoose';

import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import { MongoRejectionReasonAdapter } from '../src/involve/rejection-reason.mongo.adapter';
import { RejectionReasonService } from '../src/involve/rejection-reason.service';
import {
  parseRejectionReasonBackfillOptions,
  runRejectionReasonBackfill,
  type RejectionReasonBackfillConversionModel,
} from '../src/involve/rejection-reason-backfill';
import { createMongoRejectionReasonBackfillStore } from '../src/involve/rejection-reason-backfill.mongo.adapter';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
  type RejectionReasonNoteMapDocument,
} from '../src/involve/schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
  type UnmappedRejectionNoteDocument,
} from '../src/involve/schemas/unmapped-rejection-note.schema';

const log = (message: string) =>
  console.log(`[backfill-rejection-reason-types] ${message}`);

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

async function main() {
  const options = parseRejectionReasonBackfillOptions(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const target = sanitizedMongoTarget(uri);
  const expectedTarget = `${target.hosts}/${target.database ?? 'test'}`;
  if (options.apply) {
    if (!target.database) {
      throw new Error(
        'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
      );
    }
    if (argument('confirm-target') !== expectedTarget) {
      throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
    }
  }

  log(
    options.apply ? 'mode: APPLY (writes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(uri);
  try {
    const conversionModel = (mongoose.models[Conversion.name] ??
      mongoose.model(Conversion.name, ConversionSchema)) as Model<Conversion>;
    const unmappedModel = (mongoose.models[UnmappedRejectionNote.name] ??
      mongoose.model(
        UnmappedRejectionNote.name,
        UnmappedRejectionNoteSchema,
      )) as Model<UnmappedRejectionNoteDocument>;
    const mapModel = (mongoose.models[RejectionReasonNoteMap.name] ??
      mongoose.model(
        RejectionReasonNoteMap.name,
        RejectionReasonNoteMapSchema,
      )) as Model<RejectionReasonNoteMapDocument>;

    const report = await runRejectionReasonBackfill(
      {
        store: createMongoRejectionReasonBackfillStore(
          conversionModel as unknown as RejectionReasonBackfillConversionModel,
        ),
        rejectionReasons: new RejectionReasonService(
          new MongoRejectionReasonAdapter(unmappedModel, mapModel),
        ),
      },
      options,
    );
    console.log(JSON.stringify({ target: expectedTarget, ...report }, null, 2));
    if (!options.apply) {
      log('dry run complete: nothing was written.');
    }
    if (report.errors > 0) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `[backfill-rejection-reason-types] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
