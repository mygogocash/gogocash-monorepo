/**
 * #3100 — dry-run-by-default catch-up for approved purchases that still owe
 * GGQ points (including approvals older than the nightly 90-day window).
 *
 * Usage (from apps/api):
 *   MONGO_URI='…' npm run catchup:purchase-ggq-points
 *   MONGO_URI='…' npm run catchup:purchase-ggq-points -- --dry-run
 *   MONGO_URI='…' npm run catchup:purchase-ggq-points -- --apply --confirm --confirm-target=<hosts>/<db>
 *
 * Points only — never pays the referral bonus. Confirm REFERRAL_BONUS_ENABLED
 * is off before apply (#3101). Do not run --apply against production from an
 * agent. See docs/runbooks/3100-purchase-ggq-points-catchup.md.
 */

import 'dotenv/config';
import { NestFactory } from '@nestjs/core';

import { TasksService } from '../src/point/tasksService';
import { PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS } from '../src/point/purchase-payout-repair';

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

function parseArgs(): { apply: boolean; limit: number } {
  // `--dry-run` beats `--apply`: contradictory flags must not resolve to write.
  const apply =
    process.argv.includes('--apply') &&
    process.argv.includes('--confirm') &&
    !process.argv.includes('--dry-run');
  let limit = 5000;
  const limitArg = argument('limit');
  if (limitArg) {
    const parsed = Number.parseInt(limitArg, 10);
    if (Number.isFinite(parsed) && parsed > 0) limit = Math.min(parsed, 20_000);
  }
  return { apply, limit };
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI || process.env.DATABASE_URL;
  if (!uri) {
    console.error(
      '[catchup-purchase-ggq-points] MONGO_URI or DATABASE_URL is required.',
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
      event: 'catchup-purchase-ggq-points.start',
      mode: apply ? 'apply' : 'dry-run',
      target,
      limit,
      payout: 'points_only',
      referralBonus: 'never',
      repairWindowDays: PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
    }),
  );

  process.env.MONGO_APP_NAME = 'gogocash-script-catchup-purchase-ggq-points';
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- after MONGO_APP_NAME
  const { AppModule } =
    require('../src/app.module') as typeof import('../src/app.module');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const tasks = app.get(TasksService);
    const report = await tasks.catchupPurchaseGgqPoints({ apply, limit });
    console.log(JSON.stringify(report, null, 2));
    if (!apply) {
      console.log(
        'Dry-run only. After reviewing the list (and confirming REFERRAL_BONUS_ENABLED is off), apply with --apply --confirm --confirm-target=<hosts>/<db>.',
      );
    }
  } finally {
    await app.close();
  }
}

void main().catch((error) => {
  console.error(
    '[catchup-purchase-ggq-points]',
    error instanceof Error ? error.stack ?? error.message : error,
  );
  process.exitCode = 1;
});
