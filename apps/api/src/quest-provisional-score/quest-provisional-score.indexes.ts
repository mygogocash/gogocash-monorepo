import { isDeepStrictEqual } from 'node:util';

export type QuestProvisionalScoreRequiredIndex = {
  collection: string;
  name: string;
  key: Record<string, 1 | -1>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

export type QuestProvisionalScoreObservedIndex = {
  name?: string;
  key?: Record<string, 1 | -1>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
};

export function questProvisionalScoreIndexMatches(
  required: QuestProvisionalScoreRequiredIndex,
  observed: QuestProvisionalScoreObservedIndex,
): boolean {
  return (
    observed.name === required.name &&
    isDeepStrictEqual(
      Object.entries(observed.key ?? {}),
      Object.entries(required.key),
    ) &&
    Boolean(observed.unique) === Boolean(required.unique) &&
    observed.sparse !== true &&
    isDeepStrictEqual(
      observed.partialFilterExpression ?? null,
      required.partialFilterExpression ?? null,
    ) &&
    observed.collation === undefined
  );
}

export const QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES: readonly QuestProvisionalScoreRequiredIndex[] =
  [
    {
      collection: 'quest_conversion_score_events',
      name: 'uniq_quest_conversion_score_event',
      key: { event_key: 1 },
      unique: true,
    },
    {
      collection: 'quest_conversion_score_events',
      name: 'quest_score_event_user_timeline',
      key: {
        quest_id: 1,
        projection_version: 1,
        user_id: 1,
        observed_at: 1,
      },
    },
    {
      collection: 'quest_conversion_score_states',
      name: 'uniq_quest_conversion_score_state',
      key: { quest_id: 1, projection_version: 1, conversion_id: 1 },
      unique: true,
    },
    {
      collection: 'quest_conversion_score_states',
      name: 'quest_score_state_active_user',
      key: {
        quest_id: 1,
        projection_version: 1,
        user_id: 1,
        score_active: 1,
      },
    },
    {
      collection: 'quest_user_score_projections',
      name: 'uniq_quest_user_score_projection',
      key: { quest_id: 1, projection_version: 1, user_id: 1 },
      unique: true,
    },
    {
      collection: 'quest_user_score_projections',
      name: 'quest_user_score_rank',
      key: {
        quest_id: 1,
        projection_version: 1,
        score: -1,
        user_id: 1,
      },
    },
    {
      collection: 'quest_provisional_score_jobs',
      name: 'uniq_quest_provisional_score_job',
      key: { job_key: 1 },
      unique: true,
    },
    {
      collection: 'quest_provisional_score_jobs',
      name: 'quest_provisional_score_job_dispatch',
      key: {
        status: 1,
        available_at: 1,
        lease_expires_at: 1,
        createdAt: 1,
      },
    },
    {
      collection: 'quest_provisional_score_leases',
      name: 'uniq_quest_provisional_score_lease',
      key: { lease_key: 1 },
      unique: true,
    },
    {
      collection: 'points',
      name: 'quest_score_point_gap_scan',
      key: { updatedAt: 1, _id: 1 },
    },
    {
      collection: 'quest_conversion_score_operations',
      name: 'uniq_quest_conversion_score_operation',
      key: { run_id: 1 },
      unique: true,
    },
    {
      collection: 'quest_conversion_score_operations',
      name: 'uniq_quest_authoritative_reconciliation_cycle',
      key: { action: 1, authoritative_reconciliation_completed_at: 1 },
      unique: true,
      partialFilterExpression: {
        action: 'reconcile',
        status: 'completed',
        authoritative_reconciliation_completed_at: {
          $type: 'date',
        },
      },
    },
    {
      collection: 'quest_conversion_score_operator_preimages',
      name: 'uniq_quest_score_operator_preimage_sequence',
      key: { source_run_id: 1, sequence: 1 },
      unique: true,
    },
    {
      collection: 'quest_conversion_score_operator_cursors',
      name: 'uniq_quest_score_operator_cursor',
      key: { run_id: 1 },
      unique: true,
    },
    {
      collection: 'quest_conversion_score_operator_rollbacks',
      name: 'uniq_quest_score_operator_rollback_source',
      key: { source_run_id: 1, source_journal_id: 1 },
      unique: true,
    },
  ];
