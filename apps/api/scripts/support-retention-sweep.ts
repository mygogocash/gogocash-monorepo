/**
 * Plan 2026-09-27 §14 / D-13 (S14) — owner-run support retention sweep.
 *
 * Deletes support threads (messages first) whose `retain_until` has passed,
 * except while the linked member has an open missing-order claim, plus
 * "GoGoCash updates" items and stale read cursors older than 12 months. See
 * `src/support-inbox/support-retention.service.ts` for the exact rules.
 *
 * Run (Gate 2 — owner-authorized; dry run is the DEFAULT):
 *   node -r ./scripts/register-swc-runtime.cjs scripts/support-retention-sweep.ts --dry-run
 *   SUPPORT_RETENTION_SWEEP_ENABLED=1 node -r ./scripts/register-swc-runtime.cjs scripts/support-retention-sweep.ts --apply
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed). The dry run
 * counts every due thread and every due "GoGoCash updates" item and cursor;
 * --apply deletes at most 1000 threads and 50,000 items and cursors per run
 * (as the daily cron does) and refuses unless SUPPORT_RETENTION_SWEEP_ENABLED=1.
 * Deletions cannot be undone: take a mongodump before --apply, and get legal
 * sign-off on the dry-run report first. Reads MONGO_URI from the environment.
 * Prints counts only — never ids, members or message text.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';

import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
} from '../src/notification-campaign/schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
} from '../src/notification-campaign/schemas/campaign-inbox-item.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../src/offer/schemas/missing-order.schema';
import {
  SupportMessage,
  SupportMessageSchema,
} from '../src/support-inbox/schemas/support-message.schema';
import {
  SupportThread,
  SupportThreadSchema,
} from '../src/support-inbox/schemas/support-thread.schema';
import { MongoSupportCampaignInboxPurgeAdapter } from '../src/support-inbox/support-campaign-inbox-purge.mongo.adapter';
import { MongoSupportInboxMemberRecordsAdapter } from '../src/support-inbox/support-inbox-member-records.mongo.adapter';
import { MongoSupportRetentionAdapter } from '../src/support-inbox/support-retention.mongo.adapter';
import {
  formatSupportRetentionReport,
  SupportRetentionDisabledError,
  SupportRetentionService,
  type SupportRetentionSweepOptions,
} from '../src/support-inbox/support-retention.service';

export type SupportRetentionSweepCliOptions = { apply: boolean };

export function parseSupportRetentionSweepOptions(
  argv: readonly string[],
): SupportRetentionSweepCliOptions {
  // `--dry-run` beats `--apply`: contradictory flags must not resolve to the
  // deleting reading.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

/**
 * What the CLI asks the sweep for. The dry run lifts every per-run cap, so
 * the report the owner signs off on carries the full totals; --apply keeps
 * the caps of the daily cron.
 */
export function supportRetentionSweepRunOptions(
  cli: SupportRetentionSweepCliOptions,
): SupportRetentionSweepOptions {
  return cli.apply
    ? { dryRun: false }
    : {
        dryRun: true,
        maxThreads: Number.POSITIVE_INFINITY,
        maxCampaignRows: Number.POSITIVE_INFINITY,
      };
}

const log = (message: string) =>
  console.log(`[support-retention-sweep] ${message}`);

function modelFor<T>(name: string, schema: mongoose.Schema): Model<T> {
  return (mongoose.models[name] ?? mongoose.model(name, schema)) as Model<T>;
}

async function main() {
  const options = parseSupportRetentionSweepOptions(process.argv.slice(2));
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  log(
    options.apply ? 'mode: APPLY (deletes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(mongoUri);

  const service = new SupportRetentionService(
    new MongoSupportRetentionAdapter(
      modelFor(SupportThread.name, SupportThreadSchema) as never,
      modelFor(SupportMessage.name, SupportMessageSchema) as never,
    ),
    // #6468 Part 10b: the sweep reads only claims through this port. The
    // withdrawal and conversion models stay unregistered here: registering
    // them would build their indexes when the script connects.
    new MongoSupportInboxMemberRecordsAdapter(
      modelFor(MissionOrder.name, MissionOrderSchema) as never,
      undefined as never,
      undefined as never,
    ),
    // #6468 Part 10c: the "GoGoCash updates" purge, on the two models the
    // script already registered.
    new MongoSupportCampaignInboxPurgeAdapter(
      modelFor(CampaignInboxItem.name, CampaignInboxItemSchema) as never,
      modelFor(CampaignInboxCursor.name, CampaignInboxCursorSchema) as never,
    ),
  );
  try {
    const report = await service.sweep(
      supportRetentionSweepRunOptions(options),
    );
    log(formatSupportRetentionReport(report));
    if (!options.apply) {
      log('dry run complete — nothing was written.');
    } else if (report.truncated) {
      log('stopped at the per-run cap — run again to continue.');
    }
  } catch (error) {
    if (error instanceof SupportRetentionDisabledError) {
      console.error(
        '[support-retention-sweep] refused: SUPPORT_RETENTION_SWEEP_ENABLED is not 1.',
      );
      process.exitCode = 1;
    } else {
      throw error;
    }
  } finally {
    await mongoose.disconnect();
  }
}

// Only run when executed directly, so the spec can import the pure helpers.
if (require.main === module) {
  main().catch((error) => {
    const code = (error as { code?: unknown })?.code;
    console.error(
      `[support-retention-sweep] fatal code=${
        typeof code === 'number' || typeof code === 'string' ? code : 'unknown'
      }`,
    );
    process.exit(1);
  });
}
