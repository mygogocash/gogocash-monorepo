export type QuestTaskTransactionCapability = {
  supported: boolean;
  topology:
    'replica-set' | 'mongos' | 'standalone' | 'postgres' | 'unavailable';
  logical_sessions: boolean;
};

export type SourceConfigFenceRecord = {
  _id?: unknown;
  fence_key?: unknown;
  revision?: unknown;
};

export type IdentityIndexInspection = {
  missing: string[];
  taskV2ArtifactsDetected: boolean;
};

/**
 * Port for Quest task-v2 transaction & durable journal readiness checks.
 * Separates MongoDB replica-set/index inspection and PostgreSQL schema/fence
 * verification from `QuestTaskTransactionService`.
 */
export abstract class QuestTaskTransactionPort {
  abstract capability(): Promise<QuestTaskTransactionCapability>;
  abstract inspectIdentityIndexes(): Promise<IdentityIndexInspection>;
  abstract readCanonicalSourceConfigFence(): Promise<SourceConfigFenceRecord | null>;
}
