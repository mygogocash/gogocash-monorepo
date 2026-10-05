/**
 * Plan 2026-09-27 §5.8 (S4) — backfill `support_threads.last_message_at`.
 *
 * The paged Customer Inbox sorts on `last_message_at`. Every write from S4 on
 * maintains it, but threads written before S4 have none; until this runs, the
 * paged list falls back to `last_inbound_at` for them (correct order, but the
 * fallback cannot use the `(last_message_at, _id)` index).
 *
 * Value: the later of `last_inbound_at` and the newest DELIVERED outbound
 * message (pending/failed staff claims are not activity).
 *
 * Run (Gate 2 — owner-authorized; dry run is the DEFAULT):
 *   node -r ./scripts/register-swc-runtime.cjs scripts/migrate-support-thread-last-message-at.ts --dry-run
 *   node -r ./scripts/register-swc-runtime.cjs scripts/migrate-support-thread-last-message-at.ts --apply
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed).
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 *
 * Idempotent and resumable: the selection filter is "no last_message_at yet"
 * and every write repeats it, so a row a live write already stamped is never
 * overwritten and a completed run reports zero. Reports counts only — never
 * ids, provider user ids, or message text.
 */

import 'dotenv/config';
import mongoose, { Model, Types } from 'mongoose';

import {
  SupportMessage,
  SupportMessageSchema,
} from '../src/support-inbox/schemas/support-message.schema';
import {
  SupportThread,
  SupportThreadSchema,
} from '../src/support-inbox/schemas/support-thread.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export type SupportLastMessageAtBackfillOptions = { apply: boolean };

export function parseSupportLastMessageAtBackfillOptions(
  argv: readonly string[],
): SupportLastMessageAtBackfillOptions {
  // `--dry-run` beats `--apply`: contradictory flags must not resolve to the
  // writing reading.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

/** `null` matches "missing OR null" — what makes a re-run resume. */
export function supportLastMessageAtBackfillFilter() {
  return { last_message_at: null } as const;
}

/** Newest delivered outbound row for one thread (legacy rows have no state). */
export function supportLastMessageAtOutboundFilter<T>(threadId: T) {
  return {
    thread_id: threadId,
    direction: 'outbound',
    delivery_state: { $nin: ['pending', 'failed'] },
  } as const;
}

export function resolveSupportThreadLastMessageAt(
  lastInboundAt: Date | null | undefined,
  lastOutboundAt: Date | null | undefined,
): Date | null {
  const candidates = [lastInboundAt, lastOutboundAt].filter(
    (value): value is Date =>
      value instanceof Date && !Number.isNaN(value.getTime()),
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((a, b) => (b.getTime() > a.getTime() ? b : a));
}

const PROGRESS_EVERY = 500;
const log = (message: string) =>
  console.log(`[migrate-support-thread-last-message-at] ${message}`);

async function main() {
  const options = parseSupportLastMessageAtBackfillOptions(
    process.argv.slice(2),
  );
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
    scriptMongoAppNameOption('migrate-support-thread-last-message-at'),
  );

  const ThreadModel = (mongoose.models[SupportThread.name] ??
    mongoose.model(
      SupportThread.name,
      SupportThreadSchema,
    )) as Model<SupportThread>;
  const MessageModel = (mongoose.models[SupportMessage.name] ??
    mongoose.model(
      SupportMessage.name,
      SupportMessageSchema,
    )) as Model<SupportMessage>;

  const filter = supportLastMessageAtBackfillFilter();
  const total = await ThreadModel.estimatedDocumentCount();
  const pending = await ThreadModel.countDocuments(filter);
  log(`threads total: ~${total}`);
  log(`threads missing last_message_at: ${pending}`);

  let scanned = 0;
  let stamped = 0;
  let unresolved = 0;
  let errors = 0;

  const cursor = ThreadModel.find(filter)
    .select({ _id: 1, last_inbound_at: 1 })
    .lean()
    .cursor();

  for await (const row of cursor) {
    scanned += 1;
    const thread = row as { _id: Types.ObjectId; last_inbound_at?: Date };
    try {
      const lastOutbound = (await MessageModel.findOne(
        supportLastMessageAtOutboundFilter(thread._id),
      )
        .sort({ createdAt: -1, _id: -1 })
        .select({ createdAt: 1 })
        .lean()) as { createdAt?: Date } | null;
      const value = resolveSupportThreadLastMessageAt(
        thread.last_inbound_at,
        lastOutbound?.createdAt ?? null,
      );
      if (!value) {
        unresolved += 1;
      } else if (!options.apply) {
        stamped += 1;
      } else {
        const result = await ThreadModel.updateOne(
          { _id: thread._id, ...filter },
          { $set: { last_message_at: value } },
        );
        stamped += result.modifiedCount;
      }
    } catch (error) {
      errors += 1;
      const code = (error as { code?: unknown })?.code;
      console.error(
        `[migrate-support-thread-last-message-at] write failed code=${
          typeof code === 'number' || typeof code === 'string'
            ? code
            : 'unknown'
        }`,
      );
    }
    if (scanned % PROGRESS_EVERY === 0) {
      log(`progress: ${scanned}/${pending} scanned`);
    }
  }

  log(
    `done — scanned=${scanned} ${options.apply ? 'stamped' : 'would-stamp'}=${stamped} ` +
      `unresolved(no timestamps)=${unresolved} errors=${errors}`,
  );
  if (!options.apply) {
    log(
      'dry run complete — nothing was written. Re-run with --apply to write.',
    );
  }
  await mongoose.disconnect();
}

// Only run when executed directly, so the spec can import the pure helpers.
if (require.main === module) {
  main().catch((error) => {
    const code = (error as { code?: unknown })?.code;
    console.error(
      `[migrate-support-thread-last-message-at] fatal code=${
        typeof code === 'number' || typeof code === 'string' ? code : 'unknown'
      }`,
    );
    process.exit(1);
  });
}
