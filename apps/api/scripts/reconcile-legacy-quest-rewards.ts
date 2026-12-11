import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
import type { Db } from 'mongodb';
import type { Pool } from 'pg';
import { PURCHASE_CREDIT_ACTIONS } from '../src/point/purchase-balance-only';
import type { LegacyRewardManifest } from '../src/tasks/legacy-reward-manifest';
import {
  buildLegacyRewardReconciliationPlan,
  type LegacyConversionEvidence,
  type LegacyPointEvidence,
  type LegacyQuestEvidence,
  type LegacyRewardBackfillOperation,
  type LegacyRewardCollection,
  type LegacyRewardReconciliationSnapshot,
  type LegacyRewardReconciliationStore,
  type LegacyRewardResolutionCommandEvidence,
  LegacyRewardRollbackArtifact,
  type LegacySocialRewardEvidence,
  runLegacyRewardRollback,
  runLegacyRewardReconciliation,
} from '../src/tasks/legacy-reward-reconciliation';
import { MongoLegacyRewardReconciliationStore } from '../src/tasks/legacy-reward-reconciliation.mongo';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

export interface LegacyRewardCliOptions {
  mode: 'dry-run' | 'apply' | 'rollback';
  runId: string;
  confirmChecksum?: string;
  confirmTarget?: string;
  reportFile?: string;
}

const ABSENT_VALUE_MARKER = '__gogocash_legacy_reward_absent__';

export function stringifyLegacyRewardReport(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, nested) =>
      nested === undefined ? { [ABSENT_VALUE_MARKER]: true } : nested,
    2,
  );
}

function decodeAbsentValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeAbsentValues);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (
      Object.keys(record).length === 1 &&
      record[ABSENT_VALUE_MARKER] === true
    ) {
      return undefined;
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, nested]) => [
        key,
        decodeAbsentValues(nested),
      ]),
    );
  }
  return value;
}

export function parseLegacyRewardRollbackArtifact(
  json: string,
): LegacyRewardRollbackArtifact {
  return decodeAbsentValues(JSON.parse(json)) as LegacyRewardRollbackArtifact;
}

function optionValue(argv: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

export function legacyRewardTargetFingerprint(uri: string): string {
  const parsed = /^(mongodb(?:\+srv)?):\/\/([^/?]+)(\/[^?]*)?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!parsed) throw new Error('MONGO_URI is not a valid MongoDB URI');
  const authority = parsed[2];
  const credentialSeparator = authority.lastIndexOf('@');
  const hosts = authority.slice(credentialSeparator + 1).toLowerCase();
  const identity = `${parsed[1].toLowerCase()}://${hosts}${parsed[3] || '/'}`;
  return createHash('sha256').update(identity).digest('hex').slice(0, 16);
}

export function parseLegacyRewardCliArgs(
  argv: string[],
): LegacyRewardCliOptions {
  const hasApply = argv.includes('--apply');
  const hasDryRun = argv.includes('--dry-run');
  const hasRollback = argv.includes('--rollback');
  if ([hasApply, hasDryRun, hasRollback].filter(Boolean).length > 1) {
    throw new Error(
      'Choose either --apply, --dry-run, or --rollback (exactly one mode)',
    );
  }
  const mode = hasRollback ? 'rollback' : hasApply ? 'apply' : 'dry-run';
  const runId = optionValue(argv, 'run-id')?.trim() || randomUUID();
  const confirmChecksum = optionValue(argv, 'confirm-checksum')?.trim();
  const confirmTarget = optionValue(argv, 'confirm-target')?.trim();
  const reportFile = optionValue(argv, 'report-file')?.trim();
  if (mode !== 'dry-run' && (!confirmChecksum || !confirmTarget)) {
    throw new Error(
      `${mode === 'apply' ? '--apply' : '--rollback'} requires --confirm-checksum and --confirm-target`,
    );
  }
  if (mode === 'rollback' && !reportFile) {
    throw new Error(
      '--rollback requires --report-file=<confirmed apply report>',
    );
  }
  return {
    mode,
    runId,
    confirmChecksum,
    confirmTarget,
    ...(reportFile ? { reportFile: resolve(reportFile) } : {}),
  };
}

export async function executeLegacyRewardReconciliation(
  store: LegacyRewardReconciliationStore,
  options: LegacyRewardCliOptions,
  actualTargetFingerprint: string,
) {
  if (options.mode === 'rollback') {
    throw new Error('Use executeLegacyRewardRollback for rollback mode');
  }
  const snapshot = await store.readSnapshot();
  const plan = buildLegacyRewardReconciliationPlan(snapshot);
  if (options.mode === 'apply') {
    if (options.confirmChecksum !== plan.evidence_checksum) {
      throw new Error(
        'Evidence checksum changed after dry-run; no writes were attempted',
      );
    }
    if (options.confirmTarget !== actualTargetFingerprint) {
      throw new Error('Target fingerprint mismatch; no writes were attempted');
    }
  }
  const frozenSnapshotStore: LegacyRewardReconciliationStore = {
    readSnapshot: async () => snapshot,
    compareAndSet: (operation) => store.compareAndSet(operation),
    ...(store.ensureIndexes
      ? { ensureIndexes: () => store.ensureIndexes!() }
      : {}),
  };
  return runLegacyRewardReconciliation(frozenSnapshotStore, {
    mode: options.mode,
    runId: options.runId,
  });
}

export async function executeLegacyRewardRollback(
  store: LegacyRewardReconciliationStore,
  artifact: LegacyRewardRollbackArtifact,
  options: LegacyRewardCliOptions,
  actualTargetFingerprint: string,
) {
  if (options.mode !== 'rollback') throw new Error('Rollback mode is required');
  if (options.confirmTarget !== actualTargetFingerprint) {
    throw new Error('Target fingerprint mismatch; no writes were attempted');
  }
  if (options.confirmChecksum !== artifact.rollback_checksum) {
    throw new Error('Rollback checksum mismatch; no writes were attempted');
  }
  return runLegacyRewardRollback(store, artifact, { runId: options.runId });
}

const PG_LEGACY_COLLECTION_TABLES: Record<LegacyRewardCollection, string> = {
  quests: 'quests',
  points: 'points',
  conversions: 'conversions',
  socialrewards: 'social_rewards',
};

const PG_ALLOWED_FIELDS: Record<LegacyRewardCollection, ReadonlySet<string>> = {
  quests: new Set([
    'legacy_payout_reconciliation_status',
    'legacy_payout_reconciliation_version',
    'legacy_payout_reconciled_at',
    'legacy_payout_config_checksum',
    'legacy_special_point_completed_at',
    'legacy_rank_payout_completed_at',
  ]),
  points: new Set(['idempotency_key']),
  conversions: new Set([
    'quest_payout_key',
    'legacy_point_reconciliation_status',
    'legacy_point_reconciliation_version',
    'legacy_point_payout_key',
    'legacy_point_amount',
    'legacy_point_reconciled_at',
    'legacy_point_completed_at',
    'legacy_point_balance_only',
  ]),
  socialrewards: new Set(['legacy_payout_key']),
};

function asUndefinedIfNull<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

export class PostgresLegacyRewardReconciliationStore implements LegacyRewardReconciliationStore {
  constructor(
    private readonly pool: Pool,
    private readonly schema?: string,
  ) {}

  async readSnapshot(): Promise<LegacyRewardReconciliationSnapshot> {
    const questsTable = pgScriptTable('quests', this.schema);
    const pointsTable = pgScriptTable('points', this.schema);
    const conversionsTable = pgScriptTable('conversions', this.schema);
    const socialRewardsTable = pgScriptTable('social_rewards', this.schema);
    const manifestsTable = pgScriptTable(
      'legacy_reward_manifests',
      this.schema,
    );
    const commandsTable = pgScriptTable(
      'legacy_reward_resolution_commands',
      this.schema,
    );

    const [
      questsRes,
      pointsRes,
      conversionsRes,
      socialRes,
      manifestsRes,
      commandsRes,
    ] = await Promise.all([
      this.pool.query<Record<string, unknown>>(`SELECT * FROM ${questsTable}`),
      this.pool.query<Record<string, unknown>>(
        `SELECT id, user_id, conversion_id, point, type, action,
                created_at, updated_at, idempotency_key, extra
         FROM ${pointsTable}
         WHERE type = 'add'
           AND (
             action = ANY($1::text[])
             OR action = 'referral'
             OR action = 'special_point_quest'
             OR action LIKE 'reward_quest_social:%'
           )`,
        [[...PURCHASE_CREDIT_ACTIONS]],
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT *
         FROM ${conversionsTable}
         WHERE offer_name = 'reward_conversion_quest'
            OR conversion_id IS NOT NULL`,
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM ${socialRewardsTable}`,
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM ${manifestsTable}`,
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM ${commandsTable}`,
      ),
    ]);

    const quests: LegacyQuestEvidence[] = questsRes.rows.map((row) => {
      const extra =
        row.extra && typeof row.extra === 'object'
          ? (row.extra as Record<string, unknown>)
          : {};
      const out: LegacyQuestEvidence = {
        ...extra,
        _id: String(row.id),
        start_date: pgAsDate(row.start_date)!,
        end_date: pgAsDate(row.end_date)!,
        reward_model: (row.reward_model as string | null) ?? undefined,
        reward_status:
          typeof row.reward_status === 'boolean'
            ? row.reward_status
            : undefined,
        timezone: (row.timezone as string | null) ?? undefined,
        ...(row.audience_kind != null || row.audience_tier_ids != null
          ? {
              audience: {
                kind: (row.audience_kind as string | null) ?? undefined,
                tier_ids: Array.isArray(row.audience_tier_ids)
                  ? (row.audience_tier_ids as string[])
                  : undefined,
              },
            }
          : {}),
        ...(row.reward_caps_max_awards_per_user != null ||
        row.reward_caps_max_referrals_per_user != null
          ? {
              reward_caps: {
                max_awards_per_user:
                  pgAsNumber(row.reward_caps_max_awards_per_user) ?? null,
                max_referrals_per_user:
                  pgAsNumber(row.reward_caps_max_referrals_per_user) ?? null,
              },
            }
          : {}),
        tasks: Array.isArray(row.tasks) ? row.tasks : undefined,
        rewards: Array.isArray(row.rewards)
          ? (row.rewards as LegacyQuestEvidence['rewards'])
          : undefined,
        facebook_page: (row.facebook_page as string | null) ?? undefined,
        facebook_post: (row.facebook_post as string | null) ?? undefined,
        line: (row.line as string | null) ?? undefined,
        legacy_payout_reconciliation_status:
          (row.legacy_payout_reconciliation_status as
            | LegacyQuestEvidence['legacy_payout_reconciliation_status']
            | null) ?? undefined,
        legacy_payout_reconciliation_version:
          pgAsNumber(row.legacy_payout_reconciliation_version) ?? undefined,
        legacy_payout_reconciled_at:
          pgAsDate(row.legacy_payout_reconciled_at) ?? undefined,
        legacy_payout_config_checksum:
          (row.legacy_payout_config_checksum as string | null) ?? undefined,
        legacy_payout_resolution_command_key:
          (row.legacy_payout_resolution_command_key as string | null) ??
          undefined,
        legacy_payout_resolution_plan_checksum:
          (row.legacy_payout_resolution_plan_checksum as string | null) ??
          undefined,
        legacy_payout_resolution_started_at:
          pgAsDate(row.legacy_payout_resolution_started_at) ?? undefined,
        legacy_special_point_completed_at:
          pgAsDate(row.legacy_special_point_completed_at) ?? undefined,
        legacy_rank_payout_completed_at:
          pgAsDate(row.legacy_rank_payout_completed_at) ?? undefined,
      };
      return out;
    });

    const points: LegacyPointEvidence[] = pointsRes.rows.map((row) => {
      const extra =
        row.extra && typeof row.extra === 'object'
          ? (row.extra as Record<string, unknown>)
          : {};
      return {
        ...extra,
        _id: String(row.id),
        user_id: String(row.user_id),
        conversion_id:
          pgAsNumber(row.conversion_id) ??
          (row.conversion_id === null ? null : undefined),
        point: pgAsNumber(row.point) ?? 0,
        type: String(row.type),
        action: String(row.action),
        createdAt: pgAsDate(row.created_at) ?? undefined,
        updatedAt: pgAsDate(row.updated_at) ?? undefined,
        idempotency_key:
          asUndefinedIfNull(row.idempotency_key as string | null) ?? undefined,
      };
    });

    const conversions: LegacyConversionEvidence[] = conversionsRes.rows.map(
      (row) => {
        const extra =
          row.extra && typeof row.extra === 'object'
            ? (row.extra as Record<string, unknown>)
            : {};
        return {
          ...extra,
          _id: String(row.id),
          conversion_id: pgAsNumber(row.conversion_id) ?? 0,
          source: (row.source as string | null) ?? undefined,
          provider_account:
            (row.provider_account as string | null) ?? undefined,
          provider_conversion_id:
            (row.provider_conversion_id as string | null) ?? undefined,
          user_id: (row.user_id as string | null) ?? undefined,
          aff_sub1: (row.aff_sub1 as string | null) ?? undefined,
          offer_name: String(row.offer_name),
          adv_sub3: (row.adv_sub3 as string | null) ?? undefined,
          adv_sub5: (row.adv_sub5 as string | null) ?? undefined,
          currency: String(row.currency),
          sale_amount: pgAsNumber(row.sale_amount) ?? 0,
          payout: pgAsNumber(row.payout) ?? 0,
          datetime_conversion: pgAsDate(row.datetime_conversion)!,
          quest_payout_key:
            (row.quest_payout_key as string | null) ?? undefined,
          conversion_status:
            (row.conversion_status as string | null) ?? undefined,
          add_point:
            typeof row.add_point === 'boolean' ? row.add_point : undefined,
          quest_synthetic_reward:
            typeof row.quest_synthetic_reward === 'boolean'
              ? row.quest_synthetic_reward
              : undefined,
          legacy_point_reconciliation_status:
            (row.legacy_point_reconciliation_status as
              | LegacyConversionEvidence['legacy_point_reconciliation_status']
              | null) ?? undefined,
          legacy_point_reconciliation_version:
            pgAsNumber(row.legacy_point_reconciliation_version) ?? undefined,
          legacy_point_payout_key:
            (row.legacy_point_payout_key as string | null) ?? undefined,
          legacy_point_amount: pgAsNumber(row.legacy_point_amount) ?? undefined,
          legacy_point_reconciled_at:
            pgAsDate(row.legacy_point_reconciled_at) ?? undefined,
          legacy_point_completed_at:
            pgAsDate(row.legacy_point_completed_at) ?? undefined,
          legacy_point_balance_only:
            typeof row.legacy_point_balance_only === 'boolean'
              ? row.legacy_point_balance_only
              : undefined,
        };
      },
    );

    const socialRewards: LegacySocialRewardEvidence[] = socialRes.rows.map(
      (row) => {
        const extra =
          row.extra && typeof row.extra === 'object'
            ? (row.extra as Record<string, unknown>)
            : {};
        return {
          ...extra,
          _id: String(row.id),
          quest_id: String(row.quest_id ?? ''),
          user_id: String(row.user_id ?? ''),
          type: String(row.type ?? ''),
          action: String(row.action ?? ''),
          reward_status: Boolean(row.reward_status),
          legacy_payout_key:
            (row.legacy_payout_key as string | null) ?? undefined,
        };
      },
    );

    const manifests: LegacyRewardManifest[] = manifestsRes.rows.map((row) => ({
      _id: String(row.id),
      manifest_key: String(row.manifest_key),
      quest_id: String(row.quest_id),
      reward_type: row.reward_type as LegacyRewardManifest['reward_type'],
      reconciliation_version: Number(row.reconciliation_version),
      status: row.status as LegacyRewardManifest['status'],
      recipients: Array.isArray(row.recipients)
        ? (row.recipients as LegacyRewardManifest['recipients'])
        : [],
      manifest_hash: String(row.manifest_hash),
      quest_config_checksum: String(row.quest_config_checksum),
      completed_at: pgAsDate(row.completed_at) ?? undefined,
    }));

    const resolutionCommands: LegacyRewardResolutionCommandEvidence[] =
      commandsRes.rows.map((row) => ({
        _id: String(row.id),
        command_key: String(row.command_key),
        quest_id: String(row.quest_id),
        reconciliation_version: Number(row.reconciliation_version),
        status: row.status as LegacyRewardResolutionCommandEvidence['status'],
        plan_checksum: String(row.plan_checksum),
        quest_snapshot_checksum: String(row.quest_snapshot_checksum),
        quest_config_checksum: String(row.quest_config_checksum),
        evidence_checksum: String(row.evidence_checksum),
        expected_manifest_hashes: Array.isArray(row.expected_manifest_hashes)
          ? (row.expected_manifest_hashes as string[])
          : [],
      }));

    const myCashbackLinks = await this.readMyCashbackLinks(conversions);

    return {
      quests,
      points,
      conversions,
      socialRewards,
      rewardLists: [],
      manifests,
      resolutionCommands,
      myCashbackLinks,
    };
  }

  private async readMyCashbackLinks(
    conversions: readonly LegacyConversionEvidence[],
  ): Promise<Array<{ buyer_id: string; user_id: string }>> {
    const buyerIds = [
      ...new Set(
        conversions
          .map((row) => row.aff_sub1)
          .filter(
            (value): value is string =>
              typeof value === 'string' && /^[a-z]+\.\d+$/.test(value.trim()),
          )
          .map((value) => value.trim()),
      ),
    ];
    if (buyerIds.length === 0) return [];

    const mycashbacksTable = pgScriptTable('user_mycashbacks', this.schema);
    const linksTable = pgScriptTable('user_mycashback_links', this.schema);
    const usersTable = pgScriptTable('users', this.schema);

    const { rows } = await this.pool.query<{
      buyer_id: string;
      user_id: string;
    }>(
      `SELECT m.buyer_id, l.user_id
       FROM ${mycashbacksTable} m
       JOIN ${linksTable} l ON l.mycashback_id = m.id
       JOIN ${usersTable} u ON u.id = l.user_id
       WHERE m.buyer_id = ANY($1::text[])
         AND u.mycashback_link_released_at IS NULL
       ORDER BY m.buyer_id ASC, l.user_id ASC`,
      [buyerIds],
    );
    return rows;
  }

  async compareAndSet(operation: LegacyRewardBackfillOperation) {
    const tableName = PG_LEGACY_COLLECTION_TABLES[operation.collection];
    const allowed = PG_ALLOWED_FIELDS[operation.collection];
    const table = pgScriptTable(tableName, this.schema);

    const params: unknown[] = [operation.id];
    const setClauses: string[] = ['updated_at = NOW()'];
    const writtenNonNullFields: string[] = [];

    for (const [field, value] of Object.entries(operation.set)) {
      if (!allowed.has(field)) {
        throw new Error(
          `Unsupported Postgres set field "${operation.collection}.${field}"`,
        );
      }
      if (value === undefined || value === null) {
        setClauses.push(`"${field}" = NULL`);
        if (
          operation.collection === 'quests' &&
          field === 'legacy_special_point_completed_at'
        ) {
          setClauses.push('legacy_special_point_completed_at_is_null = NULL');
        }
        if (
          operation.collection === 'conversions' &&
          field === 'legacy_point_amount'
        ) {
          setClauses.push('legacy_point_amount_is_null = NULL');
        }
      } else {
        writtenNonNullFields.push(field);
        params.push(value);
        setClauses.push(`"${field}" = $${params.length}`);
        if (
          operation.collection === 'quests' &&
          field === 'legacy_special_point_completed_at'
        ) {
          setClauses.push('legacy_special_point_completed_at_is_null = NULL');
        }
        if (
          operation.collection === 'conversions' &&
          field === 'legacy_point_amount'
        ) {
          setClauses.push('legacy_point_amount_is_null = NULL');
        }
      }
    }

    if (
      writtenNonNullFields.length > 0 &&
      (operation.collection === 'points' ||
        operation.collection === 'conversions')
    ) {
      params.push(writtenNonNullFields);
      const keysIdx = params.length;
      setClauses.push(
        `stored_null_keys = CASE WHEN stored_null_keys IS NULL THEN NULL ELSE NULLIF(ARRAY(SELECT k FROM unnest(stored_null_keys) AS k WHERE k <> ALL($${keysIdx}::text[])), ARRAY[]::text[]) END`,
        `stored_absent_keys = CASE WHEN stored_absent_keys IS NULL THEN NULL ELSE NULLIF(ARRAY(SELECT k FROM unnest(stored_absent_keys) AS k WHERE k <> ALL($${keysIdx}::text[])), ARRAY[]::text[]) END`,
      );
    }

    const whereClauses: string[] = ['id = $1'];
    for (const [field, expected] of Object.entries(operation.expected)) {
      if (!allowed.has(field)) {
        throw new Error(
          `Unsupported Postgres expected field "${operation.collection}.${field}"`,
        );
      }
      if (expected === undefined || expected === null) {
        whereClauses.push(`"${field}" IS NULL`);
      } else {
        params.push(expected);
        whereClauses.push(`"${field}" = $${params.length}`);
      }
    }

    const result = await this.pool.query(
      `UPDATE ${table}
       SET ${setClauses.join(', ')}
       WHERE ${whereClauses.join(' AND ')}`,
      params,
    );
    return (result.rowCount ?? 0) === 1;
  }

  async ensureIndexes(): Promise<string[]> {
    const expected = [
      'uniq_point_idempotency_key',
      'uniq_conversion_quest_payout_key',
      'uniq_social_reward_legacy_payout_key',
      'uniq_legacy_reward_manifest_key',
      'uniq_legacy_reward_manifest_quest_type',
      'uniq_legacy_reward_resolution_command',
    ];
    const { rows } = await this.pool.query<{ indexname: string }>(
      `SELECT indexname
       FROM pg_indexes
       WHERE schemaname = COALESCE($1, current_schema())
         AND indexname = ANY($2::text[])
       ORDER BY indexname ASC`,
      [this.schema ?? null, expected],
    );
    return rows.map((row) => row.indexname);
  }
}

async function main() {
  const options = parseLegacyRewardCliArgs(process.argv.slice(2));

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    const targetFingerprint = opened.targetFingerprint;
    try {
      const store = new PostgresLegacyRewardReconciliationStore(opened.pool);
      const report =
        options.mode === 'rollback'
          ? await executeLegacyRewardRollback(
              store,
              parseLegacyRewardRollbackArtifact(
                await readFile(options.reportFile!, 'utf8'),
              ),
              options,
              targetFingerprint,
            )
          : await executeLegacyRewardReconciliation(
              store,
              options,
              targetFingerprint,
            );
      process.stdout.write(
        `${stringifyLegacyRewardReport({ target_fingerprint: targetFingerprint, ...report })}\n`,
      );
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const uri = process.env.MONGO_URI?.trim();
  if (!uri) throw new Error('MONGO_URI is required');
  const targetFingerprint = legacyRewardTargetFingerprint(uri);
  await mongoose.connect(uri, { autoIndex: false });
  try {
    if (!mongoose.connection.db) throw new Error('Mongo database unavailable');
    const store = new MongoLegacyRewardReconciliationStore(
      mongoose.connection.db as unknown as Db,
    );
    const report =
      options.mode === 'rollback'
        ? await executeLegacyRewardRollback(
            store,
            parseLegacyRewardRollbackArtifact(
              await readFile(options.reportFile!, 'utf8'),
            ),
            options,
            targetFingerprint,
          )
        : await executeLegacyRewardReconciliation(
            store,
            options,
            targetFingerprint,
          );
    process.stdout.write(
      `${stringifyLegacyRewardReport({ target_fingerprint: targetFingerprint, ...report })}\n`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  void main().catch((error) => {
    process.stderr.write(
      `[legacy-reward-reconciliation] ${redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      )}\n`,
    );
    process.exitCode = 1;
  });
}
