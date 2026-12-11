import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Db } from 'mongodb';
import mongoose from 'mongoose';
import type { Pool } from 'pg';
import {
  assertLegacyRewardManifest,
  legacyQuestPayoutConfigChecksum,
} from '../src/tasks/legacy-reward-manifest';
import {
  buildLegacyManifestResolutionPlan,
  legacyManifestResolutionCommandKey,
  legacyManifestResolutionQuestChecksum,
  LegacyManifestResolutionEvidence,
  type LegacyManifestResolutionPlan,
  type LegacyManifestResolutionQuestSnapshot,
  type LegacyManifestResolutionSnapshot,
  LegacyManifestResolutionStore,
  type ResolvedLegacyRewardManifest,
} from '../src/tasks/legacy-reward-manifest-resolution';
import { MongoLegacyManifestResolutionStore } from '../src/tasks/legacy-reward-manifest-resolution.mongo';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgNewHexId,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';
import { legacyRewardTargetFingerprint } from './reconcile-legacy-quest-rewards';

export interface LegacyManifestResolutionCliOptions {
  mode: 'dry-run' | 'apply';
  questId: string;
  evidenceFile: string;
  confirmChecksum?: string;
  confirmTarget?: string;
  confirmQuest?: string;
}

function optionValue(argv: string[], name: string) {
  const prefix = `--${name}=`;
  return argv
    .find((arg) => arg.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
}

export function parseLegacyManifestResolutionArgs(
  argv: string[],
): LegacyManifestResolutionCliOptions {
  const hasApply = argv.includes('--apply');
  const hasDryRun = argv.includes('--dry-run');
  if (hasApply && hasDryRun) {
    throw new Error('Choose either --apply or --dry-run, not both');
  }
  const questId = optionValue(argv, 'quest-id');
  const evidenceFile = optionValue(argv, 'evidence-file');
  if (!questId || !evidenceFile) {
    throw new Error('--quest-id and --evidence-file are required');
  }
  const options: LegacyManifestResolutionCliOptions = {
    mode: hasApply ? 'apply' : 'dry-run',
    questId,
    evidenceFile: resolve(evidenceFile),
    confirmChecksum: optionValue(argv, 'confirm-checksum'),
    confirmTarget: optionValue(argv, 'confirm-target'),
    confirmQuest: optionValue(argv, 'confirm-quest'),
  };
  if (
    options.mode === 'apply' &&
    (!options.confirmChecksum ||
      !options.confirmTarget ||
      !options.confirmQuest)
  ) {
    throw new Error(
      '--apply requires --confirm-checksum, --confirm-target, and --confirm-quest',
    );
  }
  return options;
}

export async function executeLegacyManifestResolution(
  store: LegacyManifestResolutionStore,
  evidence: LegacyManifestResolutionEvidence,
  options: LegacyManifestResolutionCliOptions,
  targetFingerprint: string,
) {
  if (String(evidence.quest_id).trim() !== options.questId) {
    throw new Error('Evidence quest_id does not match --quest-id');
  }
  const snapshot = await store.readSnapshot(options.questId);
  const plan = buildLegacyManifestResolutionPlan(evidence, snapshot);
  if (options.mode === 'dry-run') {
    return { mode: options.mode, outcome: 'planned' as const, plan };
  }
  if (options.confirmQuest !== options.questId) {
    throw new Error('Confirmed quest does not match --quest-id');
  }
  if (options.confirmTarget !== targetFingerprint) {
    throw new Error('Confirmed target does not match the connected database');
  }
  if (options.confirmChecksum !== plan.plan_checksum) {
    throw new Error('Manifest resolution checksum changed after dry-run');
  }
  const outcome = await store.apply(plan);
  return { mode: options.mode, outcome, plan };
}

function sameResolvedManifest(
  current: ResolvedLegacyRewardManifest | undefined,
  planned: ResolvedLegacyRewardManifest,
): boolean {
  if (!current) return false;
  try {
    assertLegacyRewardManifest(
      current,
      planned.quest_id,
      planned.reward_type,
      planned.reconciliation_version,
      planned.quest_config_checksum,
    );
  } catch {
    return false;
  }
  return (
    current.manifest_key === planned.manifest_key &&
    current.manifest_hash === planned.manifest_hash &&
    current.quest_config_checksum === planned.quest_config_checksum &&
    current.resolution_evidence_checksum ===
      planned.resolution_evidence_checksum &&
    current.reviewed_by === planned.reviewed_by &&
    current.review_reference === planned.review_reference &&
    (current.no_recipient_reason ?? '') === (planned.no_recipient_reason ?? '')
  );
}

function mapPgQuestSnapshot(
  row: Record<string, unknown>,
): LegacyManifestResolutionQuestSnapshot & {
  legacy_payout_resolution_command_key?: string | null;
  legacy_payout_resolution_plan_checksum?: string | null;
  legacy_payout_config_checksum?: string | null;
} {
  return {
    _id: String(row.id),
    reward_model: (row.reward_model as string | null) ?? undefined,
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
    start_date: pgAsDate(row.start_date) ?? undefined,
    end_date: pgAsDate(row.end_date) ?? undefined,
    reward_distribution_mode:
      (row.reward_distribution_mode as string | null) ?? undefined,
    reward_distribution_delay_days:
      pgAsNumber(row.reward_distribution_delay_days) ?? undefined,
    reward_distribution_scheduled_at:
      pgAsDate(row.reward_distribution_scheduled_at) ?? undefined,
    facebook_page: (row.facebook_page as string | null) ?? undefined,
    facebook_post: (row.facebook_post as string | null) ?? undefined,
    line: (row.line as string | null) ?? undefined,
    config_revision: pgAsNumber(row.config_revision) ?? undefined,
    campaign_revision: pgAsNumber(row.campaign_revision) ?? undefined,
    rewards: Array.isArray(row.rewards)
      ? (row.rewards as LegacyManifestResolutionQuestSnapshot['rewards'])
      : undefined,
    legacy_payout_reconciliation_status:
      (row.legacy_payout_reconciliation_status as string | null) ?? undefined,
    legacy_payout_reconciliation_version:
      pgAsNumber(row.legacy_payout_reconciliation_version) ?? undefined,
    legacy_payout_resolution_command_key:
      (row.legacy_payout_resolution_command_key as string | null) ?? null,
    legacy_payout_resolution_plan_checksum:
      (row.legacy_payout_resolution_plan_checksum as string | null) ?? null,
    legacy_payout_config_checksum:
      (row.legacy_payout_config_checksum as string | null) ?? null,
  };
}

function mapPgManifest(
  row: Record<string, unknown>,
): ResolvedLegacyRewardManifest {
  return {
    _id: String(row.id),
    manifest_key: String(row.manifest_key),
    quest_id: String(row.quest_id),
    reward_type: row.reward_type as ResolvedLegacyRewardManifest['reward_type'],
    reconciliation_version: Number(row.reconciliation_version),
    status: row.status as ResolvedLegacyRewardManifest['status'],
    recipients: Array.isArray(row.recipients)
      ? (row.recipients as ResolvedLegacyRewardManifest['recipients'])
      : [],
    manifest_hash: String(row.manifest_hash),
    quest_config_checksum: String(row.quest_config_checksum),
    completed_at: pgAsDate(row.completed_at) ?? undefined,
    reviewed_by: String(row.reviewed_by ?? ''),
    review_reference: String(row.review_reference ?? ''),
    resolution_evidence_checksum: String(
      row.resolution_evidence_checksum ?? '',
    ),
    ...(row.no_recipient_reason
      ? { no_recipient_reason: String(row.no_recipient_reason) }
      : {}),
  };
}

export class PostgresLegacyManifestResolutionStore implements LegacyManifestResolutionStore {
  constructor(
    private readonly pool: Pool,
    private readonly schema?: string,
  ) {}

  async readSnapshot(
    questId: string,
  ): Promise<LegacyManifestResolutionSnapshot> {
    const questsTable = pgScriptTable('quests', this.schema);
    const manifestsTable = pgScriptTable(
      'legacy_reward_manifests',
      this.schema,
    );

    const [questRes, manifestsRes] = await Promise.all([
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM ${questsTable} WHERE id = $1 LIMIT 1`,
        [questId],
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM ${manifestsTable} WHERE quest_id = $1 ORDER BY id ASC`,
        [questId],
      ),
    ]);

    return {
      quest: questRes.rows[0] ? mapPgQuestSnapshot(questRes.rows[0]) : null,
      manifests: manifestsRes.rows.map(mapPgManifest),
    };
  }

  async apply(
    plan: LegacyManifestResolutionPlan,
  ): Promise<'inserted' | 'already_applied'> {
    const questsTable = pgScriptTable('quests', this.schema);
    const manifestsTable = pgScriptTable(
      'legacy_reward_manifests',
      this.schema,
    );
    const commandsTable = pgScriptTable(
      'legacy_reward_resolution_commands',
      this.schema,
    );

    const commandKey = legacyManifestResolutionCommandKey(plan.quest_id);
    const { rows: questRows } = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM ${questsTable} WHERE id = $1 LIMIT 1`,
      [plan.quest_id],
    );
    const currentRow = questRows[0];
    if (!currentRow) {
      throw new Error('Quest disappeared before manifest apply');
    }
    const current = mapPgQuestSnapshot(currentRow);
    if (
      legacyQuestPayoutConfigChecksum(current) !== plan.quest_config_checksum ||
      legacyManifestResolutionQuestChecksum(current) !==
        plan.quest_snapshot_checksum
    ) {
      throw new Error('Quest changed after manifest dry-run');
    }

    const existingCommandKey = String(
      current.legacy_payout_resolution_command_key ?? '',
    );
    const existingPlanChecksum = String(
      current.legacy_payout_resolution_plan_checksum ?? '',
    );
    if (
      (existingCommandKey && existingCommandKey !== commandKey) ||
      (existingPlanChecksum && existingPlanChecksum !== plan.plan_checksum)
    ) {
      throw new Error('Quest is frozen by a different resolution command');
    }

    const now = new Date();
    if (!existingCommandKey) {
      const frozen = await this.pool.query(
        `UPDATE ${questsTable}
         SET legacy_payout_resolution_command_key = $2,
             legacy_payout_resolution_plan_checksum = $3,
             legacy_payout_config_checksum = $4,
             legacy_payout_resolution_started_at = $5,
             updated_at = $5
         WHERE id = $1
           AND COALESCE(config_revision, 0) = $6
           AND COALESCE(campaign_revision, 0) = $7
           AND legacy_payout_reconciliation_status IN ('pending', 'quarantined')
           AND legacy_payout_resolution_command_key IS NULL`,
        [
          plan.quest_id,
          commandKey,
          plan.plan_checksum,
          plan.quest_config_checksum,
          now,
          plan.expected_config_revision,
          plan.expected_campaign_revision,
        ],
      );
      if ((frozen.rowCount ?? 0) !== 1) {
        const { rows: winnerRows } = await this.pool.query<
          Record<string, unknown>
        >(`SELECT * FROM ${questsTable} WHERE id = $1 LIMIT 1`, [
          plan.quest_id,
        ]);
        const winner = winnerRows[0];
        if (
          winner?.legacy_payout_resolution_command_key !== commandKey ||
          winner?.legacy_payout_resolution_plan_checksum !==
            plan.plan_checksum ||
          winner?.legacy_payout_config_checksum !== plan.quest_config_checksum
        ) {
          throw new Error(
            'Quest changed or left pending/quarantined before freeze',
          );
        }
      }
    } else if (
      String(current.legacy_payout_config_checksum ?? '') !==
      plan.quest_config_checksum
    ) {
      throw new Error('Quest resolution config checksum conflicts');
    }

    const expectedManifestHashes = plan.manifests
      .map((manifest) => manifest.manifest_hash)
      .sort();

    const insertCmd = await this.pool.query(
      `INSERT INTO ${commandsTable} (
         id, command_key, quest_id, reconciliation_version, status,
         plan_checksum, quest_snapshot_checksum, quest_config_checksum,
         evidence_checksum, expected_manifest_hashes, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, 'preparing', $5, $6, $7, $8, $9::text[], $10, $10)
       ON CONFLICT (command_key) DO NOTHING`,
      [
        pgNewHexId(),
        commandKey,
        plan.quest_id,
        plan.reconciliation_version,
        plan.plan_checksum,
        plan.quest_snapshot_checksum,
        plan.quest_config_checksum,
        plan.evidence_checksum,
        expectedManifestHashes,
        now,
      ],
    );
    const commandInserted = (insertCmd.rowCount ?? 0) === 1;

    const { rows: commandRows } = await this.pool.query<
      Record<string, unknown>
    >(`SELECT * FROM ${commandsTable} WHERE command_key = $1 LIMIT 1`, [
      commandKey,
    ]);
    const command = commandRows[0];
    if (
      !command ||
      String(command.quest_id) !== plan.quest_id ||
      Number(command.reconciliation_version) !== plan.reconciliation_version ||
      !['preparing', 'complete'].includes(String(command.status)) ||
      command.plan_checksum !== plan.plan_checksum ||
      command.quest_config_checksum !== plan.quest_config_checksum ||
      command.evidence_checksum !== plan.evidence_checksum ||
      JSON.stringify(
        [...((command.expected_manifest_hashes as string[]) ?? [])].sort(),
      ) !== JSON.stringify(expectedManifestHashes) ||
      (command.status === 'preparing' &&
        command.quest_snapshot_checksum !== plan.quest_snapshot_checksum)
    ) {
      throw new Error('Immutable manifest resolution command conflicts');
    }

    for (const manifest of plan.manifests) {
      await this.pool.query(
        `INSERT INTO ${manifestsTable} (
           id, manifest_key, quest_id, reward_type, reconciliation_version,
           status, recipients, manifest_hash, quest_config_checksum,
           reviewed_by, review_reference, resolution_evidence_checksum,
           no_recipient_reason, created_at, updated_at
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7::jsonb, $8, $9,
           $10, $11, $12,
           $13, $14, $14
         )
         ON CONFLICT (manifest_key) DO NOTHING`,
        [
          pgNewHexId(),
          manifest.manifest_key,
          plan.quest_id,
          manifest.reward_type,
          manifest.reconciliation_version,
          manifest.status,
          JSON.stringify(manifest.recipients),
          manifest.manifest_hash,
          manifest.quest_config_checksum,
          manifest.reviewed_by,
          manifest.review_reference,
          manifest.resolution_evidence_checksum,
          manifest.no_recipient_reason ?? null,
          now,
        ],
      );

      const { rows: persistedRows } = await this.pool.query<
        Record<string, unknown>
      >(`SELECT * FROM ${manifestsTable} WHERE manifest_key = $1 LIMIT 1`, [
        manifest.manifest_key,
      ]);
      const persisted = persistedRows[0]
        ? mapPgManifest(persistedRows[0])
        : undefined;
      if (!sameResolvedManifest(persisted, manifest)) {
        throw new Error(
          'Legacy reward manifest CAS conflict: immutable evidence already exists',
        );
      }
    }

    const { rows: allPersistedRows } = await this.pool.query<
      Record<string, unknown>
    >(`SELECT * FROM ${manifestsTable} WHERE quest_id = $1`, [plan.quest_id]);
    const persistedManifests = allPersistedRows.map(mapPgManifest);
    if (
      persistedManifests.length !== plan.manifests.length ||
      !plan.manifests.every((manifest) =>
        sameResolvedManifest(
          persistedManifests.find(
            (candidate) => candidate.manifest_key === manifest.manifest_key,
          ),
          manifest,
        ),
      )
    ) {
      throw new Error('Manifest resolution is incomplete; readiness withheld');
    }

    const completion = await this.pool.query(
      `UPDATE ${commandsTable}
       SET status = 'complete',
           completed_at = $2,
           updated_at = $2
       WHERE command_key = $1
         AND plan_checksum = $3
         AND status IN ('preparing', 'complete')`,
      [commandKey, now, plan.plan_checksum],
    );
    if ((completion.rowCount ?? 0) !== 1) {
      throw new Error('Manifest resolution command completion fence was lost');
    }
    return commandInserted ? 'inserted' : 'already_applied';
  }
}

async function main() {
  const options = parseLegacyManifestResolutionArgs(process.argv.slice(2));
  const evidence = JSON.parse(
    await readFile(options.evidenceFile, 'utf8'),
  ) as LegacyManifestResolutionEvidence;

  const printOutput = (
    targetFingerprint: string,
    result: Awaited<ReturnType<typeof executeLegacyManifestResolution>>,
  ) => {
    const manifests = result.plan.manifests.map((manifest) => ({
      manifest_key: manifest.manifest_key,
      manifest_hash: manifest.manifest_hash,
      included: manifest.recipients.filter((recipient) => !recipient.excluded)
        .length,
      excluded: manifest.recipients.filter((recipient) => recipient.excluded)
        .length,
      explicitly_empty: manifest.recipients.length === 0,
    }));
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: result.mode,
          outcome: result.outcome,
          quest_id: result.plan.quest_id,
          target_fingerprint: targetFingerprint,
          plan_checksum: result.plan.plan_checksum,
          evidence_checksum: result.plan.evidence_checksum,
          already_applied: result.plan.already_applied,
          manifests,
          next_step:
            'Rerun reconcile-legacy-quest-rewards.ts in dry-run mode; apply only its newly confirmed checksum and target.',
        },
        null,
        2,
      )}\n`,
    );
  };

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    const targetFingerprint = opened.targetFingerprint;
    try {
      const result = await executeLegacyManifestResolution(
        new PostgresLegacyManifestResolutionStore(opened.pool),
        evidence,
        options,
        targetFingerprint,
      );
      printOutput(targetFingerprint, result);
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
    const result = await executeLegacyManifestResolution(
      new MongoLegacyManifestResolutionStore(
        mongoose.connection.db as unknown as Db,
      ),
      evidence,
      options,
      targetFingerprint,
    );
    printOutput(targetFingerprint, result);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  void main().catch((error) => {
    process.stderr.write(
      `${redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      )}\n`,
    );
    process.exitCode = 1;
  });
}
