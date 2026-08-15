import {
  checksum,
  stableValue,
  type LegacyRewardBackfillOperation,
} from './legacy-reward-reconciliation';
import { isLegacyRewardModel } from './legacy-reward-identity';

/*
 * Step 0 of the legacy payout pipeline (#1494).
 *
 * Every closed 2026 quest reached settlement with an empty `rewards` array:
 * the legacy payout read prizes from the mutable RewardList, which the
 * reconciliation refuses as historical proof (`mutable_reward_fallback`), and
 * the admin's reward editor freezes the moment a window closes
 * (QUEST_ECONOMICS_WINDOW_CLOSED) — correct while settling, but it also seals
 * out legitimate backfill. Nothing else writes `quest.rewards`, so the
 * pipeline's own entry requirement was unsatisfiable.
 *
 * This module is the sanctioned way in: an operator-attested evidence file, an
 * all-or-nothing plan CAS'd against the exact state the dry-run observed, and
 * a rollback artifact carried in the apply report. It writes ONLY
 * `quest.rewards` plus its own provenance fields — never a reconciliation
 * field, never a payout. The reconciliation still independently validates
 * every manifest amount against these tiers (`amount_currency_rank_mismatch`),
 * so a wrong backfill quarantines rather than pays.
 */

export const LEGACY_TIER_BACKFILL_ATTESTATION =
  'I reviewed external records for every quest listed here; each tier table is the prize structure as announced for that quest, and I accept that applying it enables the legacy payout pipeline for these quests.';

export interface LegacyTierBackfillTier {
  rank: number;
  reward: number;
  currency?: string;
}

export interface LegacyTierBackfillQuestEvidence {
  quest_id: string;
  source: string;
  tiers: LegacyTierBackfillTier[];
}

export interface LegacyTierBackfillEvidence {
  attestation: string;
  quests: LegacyTierBackfillQuestEvidence[];
}

export interface LegacyTierBackfillQuestSnapshot {
  _id: string;
  status?: string;
  reward_model?: string | null;
  start_date?: Date;
  end_date?: Date;
  rewards?: Array<{ rank: number; reward: number; currency?: string }>;
  legacy_payout_reconciliation_status?: string;
  legacy_payout_reconciliation_version?: number;
  legacy_reward_tier_backfill_run_id?: string;
  legacy_reward_tier_backfill_source?: string;
  legacy_reward_tier_backfill_at?: Date;
  legacy_reward_tier_backfill_evidence_checksum?: string;
}

export interface LegacyTierBackfillSnapshot {
  quests: LegacyTierBackfillQuestSnapshot[];
}

export interface LegacyRewardTierBackfillStore {
  readSnapshot(questIds: string[]): Promise<LegacyTierBackfillSnapshot>;
  compareAndSet(operation: LegacyRewardBackfillOperation): Promise<boolean>;
}

export type LegacyTierBackfillBlockerReason =
  | 'unknown_quest'
  | 'not_closed'
  | 'not_legacy_model'
  | 'rewards_already_present'
  | 'reconciliation_already_started'
  | 'tier_backfill_already_recorded';

export interface LegacyTierBackfillBlocker {
  reason: LegacyTierBackfillBlockerReason;
  quest_id: string;
  detail: string;
}

export interface LegacyTierBackfillBackupEntry {
  collection: 'quests';
  id: string;
  preimage: Record<string, unknown>;
}

export interface LegacyTierBackfillPlan {
  counts: {
    quests_in_evidence: number;
    quests_planned: number;
    blockers: number;
  };
  blockers: LegacyTierBackfillBlocker[];
  operations: LegacyRewardBackfillOperation[];
  evidence_checksum: string;
  rollback_checksum: string;
  backup: LegacyTierBackfillBackupEntry[];
  rollback: LegacyRewardBackfillOperation[];
}

export interface LegacyTierBackfillReport extends LegacyTierBackfillPlan {
  mode: 'dry-run' | 'apply';
  run_id: string;
  applied: { updated: number; cas_conflicts: number };
}

export interface LegacyTierBackfillRollbackArtifact {
  evidence_checksum: string;
  rollback_checksum: string;
  backup: LegacyTierBackfillBackupEntry[];
  rollback: LegacyRewardBackfillOperation[];
}

export interface LegacyTierBackfillRollbackReport {
  mode: 'rollback';
  run_id: string;
  evidence_checksum: string;
  rollback_checksum: string;
  operations: LegacyRewardBackfillOperation[];
  applied: { updated: number; already_restored: number; cas_conflicts: number };
}

const QUEST_ID_PATTERN = /^[0-9a-f]{24}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

function fail(message: string): never {
  throw new Error(`[legacy-tier-backfill evidence] ${message}`);
}

export function parseLegacyTierBackfillEvidence(
  json: string,
): LegacyTierBackfillEvidence {
  const raw = JSON.parse(json) as Partial<LegacyTierBackfillEvidence>;
  if (raw.attestation !== LEGACY_TIER_BACKFILL_ATTESTATION) {
    fail(
      'the attestation must be the exact sentence from LEGACY_TIER_BACKFILL_ATTESTATION — reviewed evidence, in your own words, goes in each quest source',
    );
  }
  if (!Array.isArray(raw.quests) || raw.quests.length === 0) {
    fail('at least one quest entry is required');
  }
  const seen = new Set<string>();
  const quests = raw.quests.map((entry, index) => {
    const where = `quests[${index}]`;
    if (
      typeof entry.quest_id !== 'string' ||
      !QUEST_ID_PATTERN.test(entry.quest_id)
    ) {
      fail(`${where}.quest_id must be a 24-hex Mongo id`);
    }
    if (seen.has(entry.quest_id)) {
      fail(`${where}.quest_id is a duplicate of an earlier entry`);
    }
    seen.add(entry.quest_id);
    if (typeof entry.source !== 'string' || entry.source.trim() === '') {
      fail(`${where}.source must name the reviewed evidence for the amounts`);
    }
    if (!Array.isArray(entry.tiers) || entry.tiers.length === 0) {
      fail(`${where}.tiers must hold at least one tier`);
    }
    const tiers = entry.tiers
      .map((tier, tierIndex) => {
        const tierWhere = `${where}.tiers[${tierIndex}]`;
        if (!Number.isInteger(tier.rank) || tier.rank < 1) {
          fail(`${tierWhere}.rank must be an integer >= 1`);
        }
        if (!Number.isFinite(tier.reward) || tier.reward <= 0) {
          fail(`${tierWhere}.reward must be a finite amount > 0`);
        }
        if (
          tier.currency !== undefined &&
          !CURRENCY_PATTERN.test(tier.currency)
        ) {
          fail(`${tierWhere}.currency must be a 3-letter uppercase code`);
        }
        return {
          rank: tier.rank,
          reward: tier.reward,
          ...(tier.currency !== undefined ? { currency: tier.currency } : {}),
        };
      })
      .sort((a, b) => a.rank - b.rank);
    tiers.forEach((tier, position) => {
      // Contiguous from rank 1: a gap or duplicate is a typo'd prize table,
      // and money typos should die here, not in a quarantine weeks later.
      if (tier.rank !== position + 1) {
        fail(
          `${where}.tiers must cover ranks 1..${tiers.length} exactly once (saw rank ${tier.rank} at position ${position + 1})`,
        );
      }
    });
    return {
      quest_id: entry.quest_id,
      source: entry.source.trim(),
      tiers,
    };
  });
  return { attestation: raw.attestation, quests };
}

const PROVENANCE_FIELDS = [
  'legacy_reward_tier_backfill_run_id',
  'legacy_reward_tier_backfill_source',
  'legacy_reward_tier_backfill_at',
  'legacy_reward_tier_backfill_evidence_checksum',
] as const;

const RECONCILIATION_FIELDS = [
  'legacy_payout_reconciliation_status',
  'legacy_payout_reconciliation_version',
] as const;

export function buildLegacyTierBackfillPlan(
  snapshot: LegacyTierBackfillSnapshot,
  evidence: LegacyTierBackfillEvidence,
  now: Date = new Date(),
): LegacyTierBackfillPlan {
  const rows = new Map(snapshot.quests.map((quest) => [quest._id, quest]));
  const blockers: LegacyTierBackfillBlocker[] = [];
  const planned: Array<{
    entry: LegacyTierBackfillQuestEvidence;
    row: LegacyTierBackfillQuestSnapshot;
  }> = [];

  for (const entry of evidence.quests) {
    const row = rows.get(entry.quest_id);
    if (!row) {
      blockers.push({
        reason: 'unknown_quest',
        quest_id: entry.quest_id,
        detail: 'No quest with this id in the snapshot',
      });
      continue;
    }
    if (!isLegacyRewardModel(row.reward_model)) {
      blockers.push({
        reason: 'not_legacy_model',
        quest_id: entry.quest_id,
        detail: `reward_model=${String(row.reward_model)} is outside the legacy payout pipeline`,
      });
      continue;
    }
    if (row.status !== 'close') {
      blockers.push({
        reason: 'not_closed',
        quest_id: entry.quest_id,
        detail: `status=${String(row.status)} — an open quest's rewards belong to the admin editor, not a backfill`,
      });
      continue;
    }
    if (RECONCILIATION_FIELDS.some((field) => row[field] !== undefined)) {
      blockers.push({
        reason: 'reconciliation_already_started',
        quest_id: entry.quest_id,
        detail:
          'Reconciliation fields exist on this quest; roll that back first — tiers are step 0',
      });
      continue;
    }
    if (PROVENANCE_FIELDS.some((field) => row[field] !== undefined)) {
      blockers.push({
        reason: 'tier_backfill_already_recorded',
        quest_id: entry.quest_id,
        detail: `A tier backfill already touched this quest (run ${String(row.legacy_reward_tier_backfill_run_id)})`,
      });
      continue;
    }
    if (Array.isArray(row.rewards) && row.rewards.length > 0) {
      blockers.push({
        reason: 'rewards_already_present',
        quest_id: entry.quest_id,
        detail: `The quest already holds ${row.rewards.length} tier(s); this tool only fills absence`,
      });
      continue;
    }
    planned.push({ entry, row });
  }

  // The checksum covers what was OBSERVED plus what was ATTESTED — never the
  // operations, so run ids and timestamps cannot mask data drift, and apply
  // can recompute it from a fresh snapshot to refuse a moved target.
  const evidenceChecksum = checksum({ snapshot, evidence });

  // All-or-nothing: one evidence file is one attested batch. A single blocker
  // empties the plan rather than shipping the "easy" half of a money change.
  const operations: LegacyRewardBackfillOperation[] =
    blockers.length > 0
      ? []
      : planned.map(({ entry, row }) => ({
          collection: 'quests',
          id: entry.quest_id,
          expected: {
            // Exactly what the snapshot observed: absent stays undefined
            // ($exists:false in the store), an explicit [] must still be [].
            rewards: Array.isArray(row.rewards) ? row.rewards : undefined,
            legacy_payout_reconciliation_status: undefined,
            legacy_payout_reconciliation_version: undefined,
            legacy_reward_tier_backfill_run_id: undefined,
          },
          set: {
            // Currency written explicitly: the reconciliation compares
            // String(reward.currency || 'THB'), and money defaults stay visible.
            rewards: entry.tiers.map((tier) => ({
              rank: tier.rank,
              reward: tier.reward,
              currency: tier.currency ?? 'THB',
            })),
            legacy_reward_tier_backfill_source: entry.source,
            legacy_reward_tier_backfill_at: now,
            legacy_reward_tier_backfill_evidence_checksum: evidenceChecksum,
          },
          identity: `tier-backfill:quests:${entry.quest_id}`,
        }));

  const backup: LegacyTierBackfillBackupEntry[] = operations.map(
    (operation) => {
      const row = rows.get(operation.id)!;
      return {
        collection: 'quests',
        id: operation.id,
        preimage: Object.fromEntries(
          Object.keys(operation.set).map((field) => [
            field,
            (row as unknown as Record<string, unknown>)[field],
          ]),
        ),
      };
    },
  );
  const rollback = operations
    .map((operation, index) => ({
      collection: operation.collection,
      id: operation.id,
      expected: { ...operation.set },
      set: { ...backup[index].preimage },
      identity: `rollback:${operation.identity}`,
    }))
    .reverse();

  return {
    counts: {
      quests_in_evidence: evidence.quests.length,
      quests_planned: operations.length,
      blockers: blockers.length,
    },
    blockers,
    operations,
    evidence_checksum: evidenceChecksum,
    rollback_checksum: checksum({
      evidence_checksum: evidenceChecksum,
      backup,
      rollback,
    }),
    backup,
    rollback,
  };
}

export async function runLegacyTierBackfill(
  store: LegacyRewardTierBackfillStore,
  evidence: LegacyTierBackfillEvidence,
  options: { mode: 'dry-run' | 'apply'; runId: string; now?: Date },
): Promise<LegacyTierBackfillReport> {
  const snapshot = await store.readSnapshot(
    evidence.quests.map((entry) => entry.quest_id),
  );
  const plan = buildLegacyTierBackfillPlan(snapshot, evidence, options.now);
  let updated = 0;
  let casConflicts = 0;
  if (options.mode === 'apply') {
    if (plan.blockers.length > 0) {
      throw new Error(
        `Evidence blockers present; no writes were attempted: ${plan.blockers
          .map((blocker) => `${blocker.quest_id}=${blocker.reason}`)
          .join(', ')}`,
      );
    }
    for (const operation of plan.operations) {
      const applied = await store.compareAndSet({
        ...operation,
        set: {
          ...operation.set,
          legacy_reward_tier_backfill_run_id: options.runId,
        },
      });
      if (applied) updated += 1;
      else casConflicts += 1;
    }
  }
  return {
    mode: options.mode,
    run_id: options.runId,
    ...withRunId(plan, options.runId),
    applied: { updated, cas_conflicts: casConflicts },
  };
}

/**
 * The plan's operations exclude the run id (it changes between dry-run and
 * apply, and the checksum must not care), but the REPORT — the document an
 * operator confirms and later rolls back from — must describe the exact write,
 * run id included, or the rollback's expected-state check could never match.
 */
function withRunId(
  plan: LegacyTierBackfillPlan,
  runId: string,
): LegacyTierBackfillPlan {
  const operations = plan.operations.map((operation) => ({
    ...operation,
    set: { ...operation.set, legacy_reward_tier_backfill_run_id: runId },
  }));
  const backup = plan.backup.map((entry) => ({
    ...entry,
    preimage: {
      ...entry.preimage,
      legacy_reward_tier_backfill_run_id: undefined,
    },
  }));
  const rollback = operations
    .map((operation, index) => ({
      collection: operation.collection,
      id: operation.id,
      expected: { ...operation.set },
      set: { ...backup[index].preimage },
      identity: `rollback:${operation.identity}`,
    }))
    .reverse();
  return {
    ...plan,
    operations,
    backup,
    rollback,
    rollback_checksum: checksum({
      evidence_checksum: plan.evidence_checksum,
      backup,
      rollback,
    }),
  };
}

function sameStable(a: unknown, b: unknown): boolean {
  return JSON.stringify([stableValue(a)]) === JSON.stringify([stableValue(b)]);
}

export async function runLegacyTierBackfillRollback(
  store: LegacyRewardTierBackfillStore,
  artifact: LegacyTierBackfillRollbackArtifact,
  options: { runId: string },
): Promise<LegacyTierBackfillRollbackReport> {
  const expectedChecksum = checksum({
    evidence_checksum: artifact.evidence_checksum,
    backup: artifact.backup,
    rollback: artifact.rollback,
  });
  if (expectedChecksum !== artifact.rollback_checksum) {
    throw new Error(
      'Rollback artifact checksum mismatch; no writes were attempted',
    );
  }
  const snapshot = await store.readSnapshot(
    artifact.rollback.map((operation) => operation.id),
  );
  const rows = new Map<string, Record<string, unknown>>(
    snapshot.quests.map((quest) => [
      quest._id,
      quest as unknown as Record<string, unknown>,
    ]),
  );
  let updated = 0;
  let alreadyRestored = 0;
  let casConflicts = 0;
  for (const operation of artifact.rollback) {
    const row = rows.get(operation.id);
    if (
      row &&
      Object.entries(operation.set).every(([field, value]) =>
        value === undefined
          ? row[field] === undefined
          : sameStable(row[field], value),
      )
    ) {
      alreadyRestored += 1;
      continue;
    }
    if (await store.compareAndSet(operation)) updated += 1;
    else casConflicts += 1;
  }
  return {
    mode: 'rollback',
    run_id: options.runId,
    evidence_checksum: artifact.evidence_checksum,
    rollback_checksum: artifact.rollback_checksum,
    operations: artifact.rollback,
    applied: {
      updated,
      already_restored: alreadyRestored,
      cas_conflicts: casConflicts,
    },
  };
}
