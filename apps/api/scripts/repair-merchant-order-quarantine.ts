/**
 * #3093 — dry-run-by-default repair for quest_conversion_quarantine rows with
 * reason merchant_order_identity_conflict.
 *
 * Usage (from apps/api):
 *   MONGO_URI='…' npm run repair:merchant-order-quarantine
 *   MONGO_URI='…' npm run repair:merchant-order-quarantine -- --dry-run
 *   MONGO_URI='…' npm run repair:merchant-order-quarantine -- --apply --confirm --confirm-target=<hosts>/<db>
 *
 * Do not run --apply against production from an agent. See
 * docs/runbooks/3093-merchant-order-identity-repair.md.
 */

import 'dotenv/config';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { NestFactory } from '@nestjs/core';

import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';
import { QuestConversionLifecycleService } from '../src/quest-task-engine/conversion-lifecycle.service';
import { resolveMerchantOrderIdentity } from '../src/quest-task-engine/merchant-order-claim';
import {
  MERCHANT_ORDER_IDENTITY_CONFLICT,
  runMerchantOrderQuarantineRepair,
  type MerchantOrderQuarantineRow,
} from '../src/quest-task-engine/repair-merchant-order-quarantine';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedTarget(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match || !match[2]?.trim()) {
    throw new Error('MONGO_URI must contain an explicit database name.');
  }
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  return `${hosts}/${decodeURIComponent(match[2]).trim()}`;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function parseArgs(): { apply: boolean; limit: number } {
  const apply =
    process.argv.includes('--apply') &&
    process.argv.includes('--confirm') &&
    !process.argv.includes('--dry-run');
  let limit = 500;
  const limitArg = argument('limit');
  if (limitArg) {
    const parsed = Number.parseInt(limitArg, 10);
    if (Number.isFinite(parsed) && parsed > 0) limit = Math.min(parsed, 5000);
  }
  return { apply, limit };
}

function strategyOf(payload: Record<string, unknown>): string {
  return resolveMerchantOrderIdentity(payload)?.strategy ?? 'unknown';
}

function merchantIdOf(payload: Record<string, unknown>): number | null {
  const identity = resolveMerchantOrderIdentity(payload);
  if (identity) return identity.merchantId;
  const merchantId = Number(payload.merchant_id);
  return Number.isSafeInteger(merchantId) && merchantId > 0 ? merchantId : null;
}

async function loadPendingRows(
  limit: number,
): Promise<MerchantOrderQuarantineRow[]> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('Mongo database handle is unavailable.');
  return (await db
    .collection('quest_conversion_quarantine')
    .find({
      status: 'pending',
      reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
    })
    .sort({ createdAt: 1 })
    .limit(limit)
    .toArray()) as MerchantOrderQuarantineRow[];
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI || process.env.DATABASE_URL;
  if (!uri) {
    console.error(
      '[repair-merchant-order-quarantine] MONGO_URI or DATABASE_URL is required.',
    );
    process.exit(2);
  }

  const target = sanitizedTarget(uri);
  const { apply, limit } = parseArgs();
  if (apply && argument('confirm-target') !== target) {
    throw new Error(`Apply requires --confirm-target=${target}.`);
  }

  console.log(
    JSON.stringify({
      event: 'repair-merchant-order-quarantine.start',
      mode: apply ? 'apply' : 'dry-run',
      target,
      limit,
      reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
    }),
  );

  if (!apply) {
    await mongoose.connect(
      uri,
      scriptMongoAppNameOption('repair-merchant-order-quarantine'),
    );
    try {
      const rows = await loadPendingRows(limit);
      const report = await runMerchantOrderQuarantineRepair(
        rows,
        { apply: false },
        {
          hash,
          resolveStrategy: strategyOf,
          resolveMerchantId: merchantIdOf,
          ingest: async () => ({ outcome: 'skipped' }),
          markResolved: async () => false,
        },
      );
      console.log(JSON.stringify(report, null, 2));
      console.log(
        'Dry-run only. After reviewing the plan, apply with --apply --confirm --confirm-target=<hosts>/<db>.',
      );
      console.log(
        'Historical forever-Pending re-read (months outside the nightly window) is tracked in #3098 — not this script.',
      );
    } finally {
      await mongoose.disconnect();
    }
    return;
  }

  process.env.MONGO_APP_NAME =
    'gogocash-script-repair-merchant-order-quarantine';
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- after MONGO_APP_NAME
  const { AppModule } =
    require('../src/app.module') as typeof import('../src/app.module');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const lifecycle = app.get(QuestConversionLifecycleService);
    await mongoose.connect(
      uri,
      scriptMongoAppNameOption('repair-merchant-order-quarantine-apply'),
    );
    const rows = await loadPendingRows(limit);
    const db = mongoose.connection.db;
    if (!db) throw new Error('Mongo database handle is unavailable.');

    const report = await runMerchantOrderQuarantineRepair(
      rows,
      { apply: true },
      {
        hash,
        resolveStrategy: strategyOf,
        resolveMerchantId: merchantIdOf,
        ingest: (payload, options) => lifecycle.ingest(payload, options),
        markResolved: async (quarantineId, sourceEventId) => {
          const update = await db
            .collection('quest_conversion_quarantine')
            .updateOne(
              {
                _id: new mongoose.Types.ObjectId(quarantineId),
                status: 'pending',
              },
              {
                $set: {
                  status: 'resolved',
                  resolved_at: new Date(),
                  ...(sourceEventId
                    ? { resolution_transition_id: sourceEventId }
                    : {}),
                },
              },
            );
          return update.matchedCount === 1;
        },
      },
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await mongoose.disconnect().catch(() => undefined);
    await app.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
