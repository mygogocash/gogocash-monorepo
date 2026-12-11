/**
 * Credit the inviters our own funnel already knows about.
 *
 * WHY THIS EXISTS: an invitation is remembered in two places that fail
 * independently. The friend's phone remembers the link and is what writes
 * `referred_by` at signup; our own server writes a funnel row from the
 * install's consent id. A friend who opens the link in LINE and finishes in
 * Safari loses the first and keeps the second — and nothing ever read the
 * second. The result is an inviter who earned nothing and a friend who never
 * knew, which is the complaint this whole programme keeps generating.
 *
 * WHAT THIS TOUCHES: members with no inviter at all. For each, it reads their
 * own converted funnel rows, takes the most recent invite those rows name, and
 * writes `referred_by`. An existing inviter is NEVER replaced — the condition
 * rides in the update filter, so a friend credited between the read and the
 * write is left exactly as they are.
 *
 * WHAT IT DELIBERATELY DOES NOT TOUCH: money. `referred_by` is what the bonus
 * engine reads at the friend's NEXT approved conversion, so a credit here earns
 * from the next purchase forward. Settled purchases are not reopened and no
 * payout is recalculated.
 *
 * PDPA: no email, phone, name or raw id is printed. Output is counts only.
 *
 * Usage:
 *   MONGO_URI='<uri>' npm run reconcile:referral-attribution:dry
 *   MONGO_URI='<uri>' npm run reconcile:referral-attribution:apply
 *   DATA_STORE=postgres POSTGRES_URL='<uri>' npm run reconcile:referral-attribution:dry
 *   DATA_STORE=postgres POSTGRES_URL='<uri>' npm run reconcile:referral-attribution:apply
 *
 * Default is a dry run. `--dry-run` beats `--apply`.
 */

import 'dotenv/config';
import mongoose, { type Connection } from 'mongoose';
import type { Pool } from 'pg';

import { postgresTransactionClient } from '../src/data-access/postgres/transaction.postgres.adapter';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from '../src/quest-task-engine/schemas/quest-outbox.schema';
import { type ReferralReconcileSummary } from '../src/user/referral-reconcile';
import { MongoReferralReconcileAdapter } from '../src/user/referral-reconcile.mongo.adapter';
import type { ReferralReconcilePort } from '../src/user/referral-reconcile.port';
import { PostgresReferralReconcileAdapter } from '../src/user/referral-reconcile.postgres.adapter';
import { executeReferralReconcile } from '../src/user/referral-reconcile.service';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from '../src/user/schemas/referral-claim.schema';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from '../src/user/schemas/referral-funnel-day.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from '../src/user/schemas/referral-visit.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  createScriptPgPool,
  redactPgUri,
  resolveScriptDataStore,
} from './pg-script-client';

export type ReferralReconcileOptions = { apply: boolean; limit: number };

export type ReferralReconcileRunResult = {
  summary: ReferralReconcileSummary;
  steps: {
    examined: number;
    stepsClaimed: number;
  };
};

export function parseReferralReconcileOptions(
  argv: readonly string[],
): ReferralReconcileOptions {
  const limitArg = argv.find((arg) => arg.startsWith('--limit='));
  const parsed = Number(limitArg?.split('=')[1]);
  return {
    apply: argv.includes('--apply') && !argv.includes('--dry-run'),
    limit: Number.isInteger(parsed) && parsed > 0 ? parsed : 500,
  };
}

/**
 * Executes attribution repair and forward step advancement through any
 * {@link ReferralReconcilePort} and emits count-only PDPA-safe output.
 */
export async function runReconcileReferralAttributionWithPort(
  port: ReferralReconcilePort,
  options: ReferralReconcileOptions,
  io?: { log?: (line: string) => void },
): Promise<ReferralReconcileRunResult> {
  const log = io?.log ?? ((line: string) => console.log(line));
  const { credited: summary, steps } = await executeReferralReconcile(port, {
    apply: options.apply,
    limit: options.limit,
  });

  const mode = options.apply ? 'applied' : 'dry run';
  log(
    `[reconcile-referral-attribution] ${mode} — examined ${summary.examined}, ` +
      `creditable ${summary.creditable}, credited ${summary.credited}, ` +
      `unknown code ${summary.unknownCode}, self-referral ${summary.selfReferral}, ` +
      `referral loop ${summary.referralCycle}, ` +
      `broken merge link ${summary.mergeUnresolved}, ` +
      `already referred ${summary.alreadyReferred}`,
  );
  log(
    `[reconcile-referral-attribution] ${mode} — forward funnel: ` +
      `${steps.examined} invited friends examined, ${steps.stepsClaimed} steps claimed`,
  );
  if (!options.apply && summary.creditable > 0) {
    log('Nothing was written. Re-run with --apply to credit these inviters.');
  }

  return { summary, steps };
}

/**
 * Runs referral attribution reconciliation directly against a PostgreSQL pool.
 */
export async function runReconcileReferralAttributionPostgres(
  pool: Pool,
  options: ReferralReconcileOptions,
  config?: { schema?: string; log?: (line: string) => void },
): Promise<ReferralReconcileRunResult> {
  const client = await postgresTransactionClient.open(pool);
  const port = new PostgresReferralReconcileAdapter(client, config?.schema);
  return runReconcileReferralAttributionWithPort(port, options, {
    log: config?.log,
  });
}

function buildMongoReconcilePort(
  connection: Connection,
): MongoReferralReconcileAdapter {
  const userModel = connection.model(User.name, UserSchema);
  const visitModel = connection.model(ReferralVisit.name, ReferralVisitSchema);
  const claimModel = connection.model(ReferralClaim.name, ReferralClaimSchema);
  const funnelModel = connection.model(
    ReferralFunnelDay.name,
    ReferralFunnelDaySchema,
  );
  const questOutboxModel = connection.model(
    QuestOutbox.name,
    QuestOutboxSchema,
  );
  return new MongoReferralReconcileAdapter(
    connection,
    userModel as never,
    visitModel as never,
    claimModel as never,
    funnelModel as never,
    questOutboxModel as never,
  );
}

/**
 * CLI entrypoint dispatching between MongoDB and PostgreSQL based on
 * `DATA_STORE` (`mongo` default, or `postgres` with `POSTGRES_URL`).
 */
export async function runReconcileReferralAttributionCli(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
  io?: { log?: (line: string) => void },
): Promise<ReferralReconcileRunResult> {
  const store = resolveScriptDataStore(env);
  const options = parseReferralReconcileOptions(argv);

  if (store === 'postgres') {
    const pool = createScriptPgPool(env.POSTGRES_URL ?? '', {
      applicationName: 'gogocash-reconcile-referral-attribution',
    });
    try {
      await pool.query('SELECT 1');
      return await runReconcileReferralAttributionPostgres(pool, options, {
        log: io?.log,
      });
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  const uri = env.MONGO_URI?.trim();
  if (!uri) {
    throw new Error('MONGO_URI is required.');
  }

  const connection = await mongoose
    .createConnection(uri, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 15_000,
    })
    .asPromise();
  try {
    const port = buildMongoReconcilePort(connection as unknown as Connection);
    return await runReconcileReferralAttributionWithPort(port, options, io);
  } finally {
    await connection.close().catch(() => undefined);
  }
}

if (require.main === module) {
  void runReconcileReferralAttributionCli(
    process.argv.slice(2),
    process.env,
  ).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      '[reconcile-referral-attribution]',
      redactPgUri(message, process.env.POSTGRES_URL),
    );
    process.exitCode = 1;
  });
}
