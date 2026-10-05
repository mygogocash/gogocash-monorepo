import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
import type { Db } from 'mongodb';

import {
  buildLegacyTierBackfillPlan,
  parseLegacyTierBackfillEvidence,
  runLegacyTierBackfill,
  runLegacyTierBackfillRollback,
  type LegacyRewardTierBackfillStore,
  type LegacyTierBackfillEvidence,
  type LegacyTierBackfillRollbackArtifact,
} from '../src/tasks/legacy-reward-tier-backfill';
import { MongoLegacyRewardTierBackfillStore } from '../src/tasks/legacy-reward-tier-backfill.mongo';
import {
  legacyRewardTargetFingerprint,
  parseLegacyRewardRollbackArtifact,
  stringifyLegacyRewardReport,
} from './reconcile-legacy-quest-rewards';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/*
 * Step 0 of docs/legacy-quest-reward-reconciliation.md (#1494): write the
 * attested historical reward tiers onto closed legacy quests whose `rewards`
 * is empty, so the reconciliation has immutable economics to validate against
 * instead of quarantining every quest as `mutable_reward_fallback`.
 *
 * Same operator contract as its two siblings: dry-run by default; apply only
 * with the dry-run's evidence checksum AND the target fingerprint; rollback
 * only from the confirmed apply report. No npm alias, deliberately.
 */

export interface LegacyTierBackfillCliOptions {
  mode: 'dry-run' | 'apply' | 'rollback';
  runId: string;
  evidenceFile?: string;
  confirmChecksum?: string;
  confirmTarget?: string;
  reportFile?: string;
}

function optionValue(argv: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

export function parseLegacyTierBackfillCliArgs(
  argv: string[],
): LegacyTierBackfillCliOptions {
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
  const evidenceFile = optionValue(argv, 'evidence-file')?.trim();
  const confirmChecksum = optionValue(argv, 'confirm-checksum')?.trim();
  const confirmTarget = optionValue(argv, 'confirm-target')?.trim();
  const reportFile = optionValue(argv, 'report-file')?.trim();
  if (mode !== 'rollback' && !evidenceFile) {
    throw new Error(`${mode} requires --evidence-file=<attested tiers json>`);
  }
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
    ...(evidenceFile ? { evidenceFile: resolve(evidenceFile) } : {}),
    confirmChecksum,
    confirmTarget,
    ...(reportFile ? { reportFile: resolve(reportFile) } : {}),
  };
}

export async function executeLegacyTierBackfill(
  store: LegacyRewardTierBackfillStore,
  evidence: LegacyTierBackfillEvidence,
  options: LegacyTierBackfillCliOptions,
  actualTargetFingerprint: string,
) {
  if (options.mode === 'rollback') {
    throw new Error('Use executeLegacyTierBackfillRollback for rollback mode');
  }
  const snapshot = await store.readSnapshot(
    evidence.quests.map((entry) => entry.quest_id),
  );
  const plan = buildLegacyTierBackfillPlan(snapshot, evidence);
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
  // Freeze the verified snapshot: the run must apply against exactly the state
  // the checksum was computed over, not a re-read that could have moved.
  const frozenSnapshotStore: LegacyRewardTierBackfillStore = {
    readSnapshot: () => Promise.resolve(snapshot),
    compareAndSet: (operation) => store.compareAndSet(operation),
  };
  return runLegacyTierBackfill(frozenSnapshotStore, evidence, {
    mode: options.mode,
    runId: options.runId,
  });
}

export async function executeLegacyTierBackfillRollback(
  store: LegacyRewardTierBackfillStore,
  artifact: LegacyTierBackfillRollbackArtifact,
  options: LegacyTierBackfillCliOptions,
  actualTargetFingerprint: string,
) {
  if (options.mode !== 'rollback') throw new Error('Rollback mode is required');
  if (options.confirmTarget !== actualTargetFingerprint) {
    throw new Error('Target fingerprint mismatch; no writes were attempted');
  }
  if (options.confirmChecksum !== artifact.rollback_checksum) {
    throw new Error('Rollback checksum mismatch; no writes were attempted');
  }
  return runLegacyTierBackfillRollback(store, artifact, {
    runId: options.runId,
  });
}

async function main() {
  const options = parseLegacyTierBackfillCliArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) throw new Error('MONGO_URI is required');
  const targetFingerprint = legacyRewardTargetFingerprint(uri);
  await mongoose.connect(uri, {
    autoIndex: false,
    ...scriptMongoAppNameOption('backfill-legacy-quest-reward-tiers'),
  });
  try {
    if (!mongoose.connection.db) throw new Error('Mongo database unavailable');
    const store = new MongoLegacyRewardTierBackfillStore(
      mongoose.connection.db as unknown as Db,
    );
    const report =
      options.mode === 'rollback'
        ? await executeLegacyTierBackfillRollback(
            store,
            // Same absent-value marker format as the sibling reports; the
            // decoder is shared so `undefined` preimages survive the JSON trip.
            parseLegacyRewardRollbackArtifact(
              await readFile(options.reportFile!, 'utf8'),
            ) as unknown as LegacyTierBackfillRollbackArtifact,
            options,
            targetFingerprint,
          )
        : await executeLegacyTierBackfill(
            store,
            parseLegacyTierBackfillEvidence(
              await readFile(options.evidenceFile!, 'utf8'),
            ),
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
      `[legacy-tier-backfill] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
