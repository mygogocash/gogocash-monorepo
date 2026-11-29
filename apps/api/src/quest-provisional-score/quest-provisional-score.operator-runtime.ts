import {
  DynamicModule,
  Injectable,
  Module,
  type Provider,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  InjectConnection,
  InjectModel,
  MongooseModule,
  getConnectionToken,
} from '@nestjs/mongoose';
import type {
  ClientSession as MongoClientSession,
  Db,
  Document as MongoDocument,
} from 'mongodb';
import {
  ClientSession as MongooseClientSession,
  Connection,
  Model,
  Types,
} from 'mongoose';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  Quest,
  QuestDocument,
  QuestSchema,
} from 'src/point/schemas/quest.schema';
import {
  DefaultQuestFxRateProvider,
  QUEST_FX_RATE_PROVIDER,
} from 'src/quest-task-engine/quest-fx-rate.provider';
import {
  CURRENT_QUEST_SCORE_SCOPE,
  QUEST_SCORE_POLICY_VERSION,
  QuestScoreAction,
  QuestScoreInspection,
  QuestScoreOperationPlan,
  QuestScoreQuestSnapshot,
  questScoreChecksum,
  questScoreOperationalPreimageHash,
} from 'src/tasks/quest-conversion-score-operator';
import {
  Conversion,
  ConversionDocument,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { QUEST_PROVISIONAL_SCORE_ENGINE_PROVIDER } from './quest-provisional-score.engine.mongo.adapter';
import { QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER } from './quest-provisional-score.queue.mongo.adapter';
import { canonicalQuestScoreProjectionEvidence } from './quest-provisional-score.evidence';
import {
  QuestPointSourceRow,
  QuestPointProjectionSnapshot,
  questPointProjectionNeedsRefresh,
  summarizeQuestPointSources,
} from './quest-provisional-score.point-source';
import {
  classifyQuestScoreCandidate,
  provisionalScoreMode,
  provisionalScoreQuestIds,
  stableScorePayloadHash,
} from './quest-provisional-score.policy';
import {
  QuestProvisionalScoreQuarantineError,
  QuestProvisionalScoreService,
  QuestScoreApplyResult,
  questScoreTransitionEventKey,
} from './quest-provisional-score.service';
import {
  QuestConversionScoreEvent,
  QuestConversionScoreEventDocument,
  QuestConversionScoreEventSchema,
} from './schemas/quest-conversion-score-event.schema';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateDocument,
  QuestConversionScoreStateSchema,
} from './schemas/quest-conversion-score-state.schema';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobDocument,
  QuestProvisionalScoreJobSchema,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionDocument,
  QuestUserScoreProjectionSchema,
} from './schemas/quest-user-score-projection.schema';

const OPERATOR_PREIMAGE_COLLECTION =
  'quest_conversion_score_operator_preimages';
const OPERATOR_CURSOR_COLLECTION = 'quest_conversion_score_operator_cursors';
const OPERATOR_ROLLBACK_COLLECTION =
  'quest_conversion_score_operator_rollbacks';

type PreparedJob = Awaited<ReturnType<QuestProvisionalScoreService['prepare']>>;
type PreparedApply = Extract<PreparedJob, { outcome: 'apply' }>;

type SourceConversion = Record<string, unknown> & {
  _id: Types.ObjectId;
  conversion_id: number;
  conversion_status: string;
  datetime_conversion: Date;
  updatedAt?: Date;
  user_id?: Types.ObjectId;
};

type RuntimeCandidate = {
  conversion: SourceConversion;
  sourcePayloadHash: string;
  observedAt?: Date;
  classification: string;
  normalizedStatus: string;
  reason: string;
  hasCurrentScoreState?: boolean;
  currentScoreActive?: boolean;
  hasLegacyPurchasePoint?: boolean;
  legacyPurchasePointId?: Types.ObjectId;
  legacyPurchaseScore?: number;
  prepared?: PreparedJob;
  quarantineCode?: string;
};

type RuntimeManifest = {
  action: QuestScoreAction;
  runId: string;
  questId: string;
  selected: RuntimeCandidate[];
  projectionOnlyUsers: Types.ObjectId[];
  inspection: QuestScoreInspection;
  moneyBoundaryHash: string;
  rawWatermark?: {
    createdAt: Date;
    id: Types.ObjectId;
  };
  conversionSourceExhausted: boolean;
  operationalEvidenceHash: string;
};

type OperatorPreimage = {
  _id: Types.ObjectId;
  source_run_id: string;
  sequence: number;
  kind: 'conversion' | 'projection_only';
  quest_id: Types.ObjectId;
  projection_version: number;
  conversion_id?: Types.ObjectId;
  user_id: Types.ObjectId;
  source_event_key?: string;
  source_event_hash?: string;
  preimage_state: MongoDocument | null;
  preimage_state_hash: string;
  preimage_projection: MongoDocument | null;
  preimage_projection_hash: string;
  postimage_state_hash?: string;
  postimage_projection_hash: string;
  money_boundary_hash: string;
  created_at: Date;
};

export type QuestScoreOperatorApplyArtifact = {
  action: Exclude<QuestScoreAction, 'rollback'>;
  run_id: string;
  quest_id: string;
  plan_checksum: string;
  artifact_checksum: string;
  journal_count?: number;
  journal_manifest_hash?: string;
};

export type QuestScoreOperatorRuntimeContext = {
  runtime: QuestProvisionalScoreOperatorRuntime;
  db: Db;
  startSession(): Promise<MongoClientSession>;
  close(): Promise<void>;
};

export function questScoreDurableConversionObservedAt(
  updatedAt: unknown,
  conversionAt: unknown,
): Date | null {
  if (!(updatedAt instanceof Date) || Number.isNaN(updatedAt.getTime())) {
    return null;
  }
  if (
    !(conversionAt instanceof Date) ||
    Number.isNaN(conversionAt.getTime()) ||
    updatedAt.getTime() < conversionAt.getTime()
  ) {
    return null;
  }
  return new Date(updatedAt);
}

export function buildQuestScoreLegacyCanarySeed(input: {
  planRunId: string;
  legacyPointId: Types.ObjectId;
  legacyScore: number;
  observedAt: Date;
  prepared: Pick<
    PreparedApply,
    | 'quest_id'
    | 'conversion_id'
    | 'user_id'
    | 'projection_version'
    | 'source_payload_hash'
    | 'score_input_hash'
    | 'score_conversion_at'
    | 'canonical_provider_identity'
    | 'merchant_id'
    | 'fx'
  >;
}): {
  eventKey: string;
  sourcePayloadHash: string;
  event: Record<string, unknown>;
  state: Record<string, unknown>;
} {
  if (
    !input.planRunId ||
    !Types.ObjectId.isValid(String(input.legacyPointId)) ||
    !Number.isSafeInteger(input.legacyScore) ||
    input.legacyScore <= 0 ||
    !(input.observedAt instanceof Date) ||
    Number.isNaN(input.observedAt.getTime())
  ) {
    throw new Error('Legacy canary seed evidence is invalid.');
  }
  const currency = String(input.prepared.fx.currency ?? '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error('Legacy canary seed currency is invalid.');
  }
  const sourcePayloadHash = stableScorePayloadHash({
    event_kind: 'operator_canary_legacy_seed',
    operation_run_id: input.planRunId,
    quest_id: String(input.prepared.quest_id),
    conversion_id: String(input.prepared.conversion_id),
    user_id: String(input.prepared.user_id),
    legacy_point_id: String(input.legacyPointId),
    legacy_score: input.legacyScore,
    rejected_source_payload_hash: input.prepared.source_payload_hash,
  });
  const eventKey = questScoreTransitionEventKey({
    quest_id: String(input.prepared.quest_id),
    conversion_id: String(input.prepared.conversion_id),
    source_payload_hash: sourcePayloadHash,
    epoch: 1,
    delta: input.legacyScore,
  });
  const fx = {
    currency,
    rate: currency === 'THB' ? 1 : 0,
    source: 'legacy_purchase_point',
    as_of: input.prepared.score_conversion_at,
  };
  const shared = {
    quest_id: input.prepared.quest_id,
    conversion_id: input.prepared.conversion_id,
    canonical_provider_identity: input.prepared.canonical_provider_identity,
    user_id: input.prepared.user_id,
    projection_version: input.prepared.projection_version,
    status: 'pending',
    classification: 'eligible',
    reason: 'operator_canary_legacy_seed',
    frozen_score: input.legacyScore,
    epoch: 1,
    fx_currency: fx.currency,
    fx_rate_to_thb: fx.rate,
    fx_source: fx.source,
    fx_as_of: fx.as_of,
    source_payload_hash: sourcePayloadHash,
    score_input_hash: input.prepared.score_input_hash,
    score_conversion_at: input.prepared.score_conversion_at,
  };
  return {
    eventKey,
    sourcePayloadHash,
    event: {
      event_key: eventKey,
      ...shared,
      delta: input.legacyScore,
      observed_at: input.observedAt,
      event_kind: 'operator_canary_seed',
    },
    state: {
      ...shared,
      score_active: true,
      merchant_id: input.prepared.merchant_id,
      last_observed_at: input.observedAt,
    },
  };
}

export function assertUniqueAuthoritativeReconciliationCycle(
  existingReceipt: unknown,
): void {
  if (existingReceipt) {
    throw new Error(
      'This authoritative reconciliation cycle already has an immutable receipt.',
    );
  }
}

export function assertQuestScoreReconciliationLeaseCurrent(
  lease: MongoDocument | null,
  expectedCompletedAt: Date,
  now: Date,
): void {
  const leaseCompletedAt =
    lease?.last_reconciliation_at instanceof Date
      ? lease.last_reconciliation_at
      : null;
  if (
    !leaseCompletedAt ||
    leaseCompletedAt.getTime() !== expectedCompletedAt.getTime() ||
    lease?.reconciliation_cursor_id ||
    lease?.reconciliation_high_water_id ||
    lease?.last_error_code ||
    (lease?.backoff_until &&
      new Date(lease.backoff_until as Date).getTime() > now.getTime())
  ) {
    throw new Error('Authoritative reconciliation lease drifted before apply.');
  }
}

export function assertQuestScoreReconciliationEvidenceCurrent(
  expected: Record<string, unknown>,
  current: Record<string, unknown>,
): void {
  if (questScoreChecksum(current) !== questScoreChecksum(expected)) {
    throw new Error(
      'Authoritative reconciliation evidence drifted before apply.',
    );
  }
}

export function questScoreReconciliationManifestHashes(input: {
  completedAt: Date;
  gaps: Array<{
    conversion: { _id: unknown };
    sourcePayloadHash: string;
  }>;
  all: Array<{
    conversion: { _id: unknown };
    sourcePayloadHash: string;
  }>;
  pointOnlyUserIds: unknown[];
  pendingJobs: number;
  failedJobs: number;
  quarantine: number;
  operationalEvidenceHash: string;
}): { classificationHash: string; sourceManifestHash: string } {
  return {
    classificationHash: questScoreChecksum({
      authoritative_completed_at: input.completedAt,
      gaps: input.gaps.map((candidate) => ({
        conversion_key: hashIdentity(candidate.conversion._id),
        source_payload_hash: candidate.sourcePayloadHash,
      })),
      point_only_users: input.pointOnlyUserIds.map(hashIdentity),
      pending_jobs: input.pendingJobs,
      failed_jobs: input.failedJobs,
      quarantine: input.quarantine,
      operational_evidence_hash: input.operationalEvidenceHash,
    }),
    sourceManifestHash: questScoreChecksum({
      conversions: input.all.map((candidate) => ({
        conversion_key: hashIdentity(candidate.conversion._id),
        source_payload_hash: candidate.sourcePayloadHash,
      })),
      operational_evidence_hash: input.operationalEvidenceHash,
    }),
  };
}

export function buildProjectionOnlyPreimageJournal(input: {
  sourceRunId: string;
  sequence: number;
  questId: Types.ObjectId;
  userId: Types.ObjectId;
  preimageProjection: MongoDocument | null;
  postimageProjection: MongoDocument;
  moneyBoundaryHash: string;
  createdAt: Date;
}): Record<string, unknown> {
  return {
    source_run_id: input.sourceRunId,
    sequence: input.sequence,
    kind: 'projection_only',
    quest_id: input.questId,
    projection_version: QUEST_SCORE_POLICY_VERSION,
    user_id: input.userId,
    preimage_state: null,
    preimage_state_hash: questScoreChecksum(null),
    preimage_projection: input.preimageProjection,
    preimage_projection_hash: questScoreChecksum(input.preimageProjection),
    postimage_projection_hash: questScoreChecksum(input.postimageProjection),
    money_boundary_hash: input.moneyBoundaryHash,
    created_at: input.createdAt,
  };
}

export function assertQuestScoreJournalPreimagesIntact(
  row: Pick<
    OperatorPreimage,
    | 'preimage_state'
    | 'preimage_state_hash'
    | 'preimage_projection'
    | 'preimage_projection_hash'
  >,
): void {
  if (
    questScoreChecksum(row.preimage_state) !== row.preimage_state_hash ||
    questScoreChecksum(row.preimage_projection) !== row.preimage_projection_hash
  ) {
    throw new Error('Quest score immutable rollback preimage journal drifted.');
  }
}

export function questScoreJournalEvidence(
  rows: Pick<
    OperatorPreimage,
    | '_id'
    | 'sequence'
    | 'kind'
    | 'quest_id'
    | 'projection_version'
    | 'conversion_id'
    | 'user_id'
    | 'source_event_key'
    | 'source_event_hash'
    | 'preimage_state_hash'
    | 'preimage_projection_hash'
    | 'postimage_state_hash'
    | 'postimage_projection_hash'
    | 'money_boundary_hash'
  >[],
): { journalCount: number; journalManifestHash: string } {
  const manifest = [...rows]
    .sort(
      (left, right) =>
        left.sequence - right.sequence ||
        String(left._id).localeCompare(String(right._id)),
    )
    .map((row) => ({
      journal_key: hashIdentity(row._id),
      sequence: row.sequence,
      kind: row.kind,
      quest_key: hashIdentity(row.quest_id),
      projection_version: row.projection_version,
      conversion_key: row.conversion_id
        ? hashIdentity(row.conversion_id)
        : null,
      user_key: hashIdentity(row.user_id),
      source_event_key_hash: row.source_event_key
        ? questScoreChecksum(row.source_event_key)
        : null,
      source_event_hash: row.source_event_hash ?? null,
      preimage_state_hash: row.preimage_state_hash,
      preimage_projection_hash: row.preimage_projection_hash,
      postimage_state_hash: row.postimage_state_hash ?? null,
      postimage_projection_hash: row.postimage_projection_hash,
      money_boundary_hash: row.money_boundary_hash,
    }));
  return {
    journalCount: manifest.length,
    journalManifestHash: questScoreChecksum(manifest),
  };
}

export function assertQuestScoreJournalEvidence(
  rows: Parameters<typeof questScoreJournalEvidence>[0],
  expectedCount: unknown,
  expectedManifestHash: unknown,
): void {
  const current = questScoreJournalEvidence(rows);
  if (
    !Number.isSafeInteger(expectedCount) ||
    Number(expectedCount) < 0 ||
    typeof expectedManifestHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(expectedManifestHash) ||
    current.journalCount !== expectedCount ||
    current.journalManifestHash !== expectedManifestHash
  ) {
    throw new Error('Quest score rollback journal count or manifest drifted.');
  }
}

export type QuestScoreFallbackOfferEvidenceRow = {
  _id: unknown;
  merchant_id?: unknown;
  extra_point?: unknown;
  disabled?: unknown;
  status?: unknown;
  updatedAt?: unknown;
};

export function questScoreOperationalEvidenceHash(
  quest: QuestScoreQuestSnapshot,
  offers: QuestScoreFallbackOfferEvidenceRow[],
): string {
  const fallbackOffers = offers
    .filter(
      (offer) =>
        Number(offer.extra_point) > 1 &&
        offer.disabled !== true &&
        !['pending_review', 'rejected'].includes(String(offer.status ?? '')),
    )
    .map((offer) => ({
      offer_key: hashIdentity(offer._id),
      merchant_id: Number(offer.merchant_id),
      extra_point: Number(offer.extra_point),
      disabled: offer.disabled === true,
      status: String(offer.status ?? ''),
    }))
    .sort(
      (left, right) =>
        left.merchant_id - right.merchant_id ||
        left.offer_key.localeCompare(right.offer_key),
    );
  return questScoreChecksum({
    quest_operational_preimage_hash: questScoreOperationalPreimageHash(quest),
    quest_window: {
      start_date: quest.start_date,
      end_date: quest.end_date,
      provisional_scoring: quest.provisional_scoring ?? null,
    },
    fallback_offers: fallbackOffers,
  });
}

export function buildProjectionOnlyCompensation(input: {
  rollbackRunId: string;
  sourceRunId: string;
  sourceJournalId: Types.ObjectId;
  preimageProjection: MongoDocument | null;
  createdAt: Date;
}): Record<string, unknown> {
  return {
    rollback_run_id: input.rollbackRunId,
    source_run_id: input.sourceRunId,
    source_journal_id: input.sourceJournalId,
    kind: 'projection_only_compensation',
    restored_projection_hash: questScoreChecksum(input.preimageProjection),
    created_at: input.createdAt,
  };
}

/**
 * Selects the five approved operational classes. It fails closed rather than
 * silently substituting a less representative source.
 */
export function selectQuestScoreCanary<
  T extends Pick<
    RuntimeCandidate,
    | 'conversion'
    | 'normalizedStatus'
    | 'hasCurrentScoreState'
    | 'currentScoreActive'
    | 'hasLegacyPurchasePoint'
    | 'quarantineCode'
  >,
>(candidates: T[], limit = 5): T[] {
  if (limit !== 5) {
    throw new Error('The current Quest canary must contain exactly five rows.');
  }
  const ordered = [...candidates].sort(compareCandidate);
  const hasPriorActiveEvidence = (row: T) =>
    !row.quarantineCode &&
    (row.currentScoreActive === true ||
      (row.hasCurrentScoreState !== true &&
        row.hasLegacyPurchasePoint === true));
  const chosen = [
    ordered.find(
      (row) =>
        row.normalizedStatus === 'pending' && hasPriorActiveEvidence(row),
    ),
    ordered.find(
      (row) =>
        !row.quarantineCode &&
        row.normalizedStatus === 'pending' &&
        row.hasCurrentScoreState !== true &&
        row.hasLegacyPurchasePoint !== true,
    ),
    // normalizeQuestConversionStatus deliberately does NOT fold paid->approved
    // (both are separately eligible), so a window whose only approved-family
    // rows are spelled 'paid' could not satisfy this canary class and the
    // operator run would abort. Prefer an exact 'approved' row so selection —
    // and therefore classification_hash — is byte-identical whenever one
    // exists; fall back to 'paid' only when none does.
    ordered.find(
      (row) => !row.quarantineCode && row.normalizedStatus === 'approved',
    ) ??
      ordered.find(
        (row) => !row.quarantineCode && row.normalizedStatus === 'paid',
      ),
    ordered.find(
      (row) =>
        row.normalizedStatus === 'rejected' && hasPriorActiveEvidence(row),
    ),
    ordered.find(
      (row) => !row.quarantineCode && row.normalizedStatus === 'yet_to_consume',
    ),
  ];
  if (chosen.some((candidate) => !candidate)) {
    throw new Error(
      'Canary requires existing-pending, missing-pending, approved, rejected-stale, and yet-to-consume sources.',
    );
  }
  const concrete = chosen as T[];
  if (new Set(concrete.map((row) => String(row.conversion._id))).size !== 5) {
    throw new Error('Canary classes must resolve to five distinct sources.');
  }
  return concrete;
}

export type QuestScoreSourceCursor = {
  source_high_water?: {
    created_at?: Date;
    id?: Types.ObjectId;
  } | null;
  conversion_source_exhausted?: boolean;
};

export function questScoreResumeSourceCandidates<
  T extends {
    conversion: {
      _id: unknown;
      datetime_conversion: Date;
    };
  },
>(all: T[], cursor: QuestScoreSourceCursor | null): T[] {
  if (cursor?.conversion_source_exhausted === true) {
    return [];
  }
  const watermark = cursor?.source_high_water;
  if (!watermark?.created_at || !watermark.id) {
    throw new Error('Resume requires a durable backfill high-water mark.');
  }
  return all.filter((candidate) =>
    isAfterWatermark(
      candidate.conversion,
      watermark.created_at!,
      watermark.id!,
    ),
  );
}

export function selectQuestScoreResumableBatch<T, U>(
  conversionCandidates: T[],
  pointOnlyUsers: U[],
  limit: number,
): {
  conversions: T[];
  pointOnlyUsers: U[];
  conversionSourceExhausted: boolean;
  completeBeforeApply: boolean;
  pointerLag: number;
} {
  const conversions = conversionCandidates.slice(0, limit);
  const selectedPointOnly = pointOnlyUsers.slice(
    0,
    Math.max(0, limit - conversions.length),
  );
  return {
    conversions,
    pointOnlyUsers: selectedPointOnly,
    conversionSourceExhausted:
      conversionCandidates.length <= conversions.length,
    completeBeforeApply:
      conversionCandidates.length === 0 && pointOnlyUsers.length === 0,
    pointerLag: conversionCandidates.length + pointOnlyUsers.length,
  };
}

export function resolveQuestScoreSourceCursorProgress(
  previous: QuestScoreSourceCursor | null,
  lastSelected:
    | {
        _id: unknown;
        datetime_conversion: Date;
      }
    | undefined,
  conversionSourceExhausted: boolean,
): {
  rawWatermark?: { createdAt: Date; id: Types.ObjectId };
  conversionSourceExhausted: boolean;
} {
  const previousWatermark = previous?.source_high_water;
  const rawWatermark = lastSelected
    ? {
        createdAt: new Date(lastSelected.datetime_conversion),
        id: new Types.ObjectId(String(lastSelected._id)),
      }
    : previousWatermark?.created_at && previousWatermark.id
      ? {
          createdAt: new Date(previousWatermark.created_at),
          id: new Types.ObjectId(String(previousWatermark.id)),
        }
      : undefined;
  return { rawWatermark, conversionSourceExhausted };
}

export function buildAppliedQuestScoreInspection(
  before: QuestScoreInspection,
  projection: ReturnType<typeof canonicalQuestScoreProjectionEvidence>,
  counts: { events: number; states: number },
  processedRows: number,
  action: QuestScoreAction,
  moneyBoundaryHash: string,
  journalEvidence?: {
    journalCount: number;
    journalManifestHash: string;
  },
): QuestScoreInspection {
  const pointerLag = Math.max(0, before.pointer_lag - processedRows);
  return {
    ...before,
    counts: {
      ...before.counts,
      events: counts.events,
      states: counts.states,
    },
    money_boundary_hash: moneyBoundaryHash,
    projection_hash: projection.projectionHash,
    ranked_leaderboard_hash: projection.rankedLeaderboardHash,
    ranked_rows: projection.rankedRows,
    ranked_rows_hash: projection.rankedRowsHash,
    tie_cohorts: projection.tieCohorts,
    tie_cohorts_hash: projection.tieCohortsHash,
    ...(journalEvidence
      ? {
          journal_count: journalEvidence.journalCount,
          journal_manifest_hash: journalEvidence.journalManifestHash,
        }
      : {}),
    complete:
      action !== 'canary' &&
      pointerLag === 0 &&
      before.counts.ambiguous === 0 &&
      before.counts.quarantined === 0,
    pointer_lag: pointerLag,
  };
}

@Injectable()
export class QuestProvisionalScoreOperatorRuntime {
  private readonly manifests = new Map<string, RuntimeManifest>();

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Quest.name)
    private readonly questModel: Model<QuestDocument>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(QuestConversionScoreEvent.name)
    private readonly eventModel: Model<QuestConversionScoreEventDocument>,
    @InjectModel(QuestConversionScoreState.name)
    private readonly stateModel: Model<QuestConversionScoreStateDocument>,
    @InjectModel(QuestUserScoreProjection.name)
    private readonly projectionModel: Model<QuestUserScoreProjectionDocument>,
    private readonly scoreService: QuestProvisionalScoreService,
    private readonly coordinator: QuestProvisionalScoreCoordinator,
  ) {}

  db(): Db {
    const db = this.connection.db;
    if (!db) throw new Error('Quest score operator database is unavailable.');
    return db as unknown as Db;
  }

  async inspect(input: {
    action: QuestScoreAction;
    quest: QuestScoreQuestSnapshot;
    runId: string;
    limit: number;
  }): Promise<QuestScoreInspection> {
    this.assertRuntimeEnabled(input.quest);
    if (
      !['canary', 'backfill', 'resume', 'gap-scan', 'reconcile'].includes(
        input.action,
      )
    ) {
      throw new Error(`Unsupported Quest score runtime action ${input.action}`);
    }
    if (input.action === 'reconcile') {
      const manifest = await this.inspectReconciliation(input);
      this.manifests.set(input.runId, manifest);
      return manifest.inspection;
    }
    const all = await this.loadInWindowCandidates(input.quest);
    await Promise.all([
      this.annotateCurrentScoreState(all, input.quest),
      input.action === 'canary'
        ? this.annotateLegacyPurchasePointEvidence(all)
        : Promise.resolve(),
    ]);
    const eligibleForAction = await this.candidatesForAction(
      input.action,
      all,
      input.quest,
    );
    const selected =
      input.action === 'canary'
        ? selectQuestScoreCanary(eligibleForAction, input.limit)
        : eligibleForAction.slice(0, input.limit);
    await this.prepareCandidates(selected, input.quest);
    const missingProjectionUsers =
      input.action === 'canary'
        ? []
        : await this.missingLegacyProjectionUsers(input.quest);
    const resumableBatch = selectQuestScoreResumableBatch(
      eligibleForAction,
      missingProjectionUsers,
      input.limit,
    );
    const projectionOnlyUsers =
      input.action === 'canary' ? [] : resumableBatch.pointOnlyUsers;

    const [
      projection,
      moneyBoundaryHash,
      existingCounts,
      operationalEvidenceHash,
    ] = await Promise.all([
      this.projectionEvidence(),
      this.moneyBoundaryHash(selected, undefined, projectionOnlyUsers),
      this.currentEventStateCounts(),
      this.operationalEvidenceHash(input.quest),
    ]);
    const counts = selected.reduce(
      (summary, candidate) => {
        if (candidate.quarantineCode) {
          const ambiguous = /ambiguous|conflict|ordering/.test(
            candidate.quarantineCode,
          );
          summary[ambiguous ? 'ambiguous' : 'quarantined'] += 1;
        } else if (
          candidate.classification === 'eligible' ||
          (candidate.prepared?.outcome === 'apply' &&
            candidate.prepared.score_active)
        ) {
          summary.eligible += 1;
        } else {
          summary.excluded += 1;
        }
        return summary;
      },
      {
        eligible: 0,
        excluded: 0,
        ambiguous: 0,
        quarantined: 0,
        events: existingCounts.events,
        states: existingCounts.states,
      },
    );
    counts.eligible += projectionOnlyUsers.length;
    const classificationManifest = selected.map((candidate) => ({
      conversion_key: hashIdentity(candidate.conversion._id),
      source_payload_hash: candidate.sourcePayloadHash,
      classification: candidate.classification,
      normalized_status: candidate.normalizedStatus,
      reason: candidate.reason,
      outcome: candidate.prepared?.outcome ?? 'quarantined',
      quarantine_code: candidate.quarantineCode,
      prior_active_evidence:
        candidate.currentScoreActive === true
          ? 'provisional_state'
          : candidate.hasLegacyPurchasePoint === true
            ? 'legacy_purchase_point'
            : 'none',
      legacy_point_key: candidate.legacyPurchasePointId
        ? hashIdentity(candidate.legacyPurchasePointId)
        : undefined,
      legacy_purchase_score: candidate.legacyPurchaseScore,
      canary_rehearsal:
        input.action === 'canary' &&
        candidate.normalizedStatus === 'rejected' &&
        candidate.hasCurrentScoreState !== true &&
        candidate.hasLegacyPurchasePoint === true
          ? 'legacy_seed_then_remove'
          : undefined,
      ...(candidate.prepared?.outcome === 'apply'
        ? {
            score_active: candidate.prepared.score_active,
            frozen_score: candidate.prepared.score,
            fx_rate_to_thb: candidate.prepared.fx.rate,
            fx_source: candidate.prepared.fx.source,
            fx_as_of: candidate.prepared.fx.as_of,
          }
        : {}),
    }));
    const projectionOnlyManifest = projectionOnlyUsers.map((userId) => ({
      user_key: hashIdentity(userId),
      classification: 'legacy_points_only',
      reason: 'materialize_referral_or_social_projection',
    }));
    const lastSelected = selected[selected.length - 1];
    const previousCursor =
      input.action === 'resume'
        ? await this.latestBackfillCursor(input.quest)
        : null;
    const conversionSourceExhausted =
      input.action !== 'canary' && resumableBatch.conversionSourceExhausted;
    const cursorProgress = resolveQuestScoreSourceCursorProgress(
      previousCursor as QuestScoreSourceCursor | null,
      lastSelected?.conversion,
      conversionSourceExhausted,
    );
    const rawWatermark = cursorProgress.rawWatermark;
    const inspection: QuestScoreInspection = {
      counts,
      classification_hash: questScoreChecksum({
        conversions: classificationManifest,
        point_only_users: projectionOnlyManifest,
        operational_evidence_hash: operationalEvidenceHash,
      }),
      source_manifest_hash: questScoreChecksum({
        conversions: eligibleForAction.map((candidate) => ({
          conversion_key: hashIdentity(candidate.conversion._id),
          source_payload_hash: candidate.sourcePayloadHash,
          classification: candidate.classification,
          normalized_status: candidate.normalizedStatus,
        })),
        point_only_users: missingProjectionUsers.map((userId) =>
          hashIdentity(userId),
        ),
        operational_evidence_hash: operationalEvidenceHash,
      }),
      money_boundary_hash: moneyBoundaryHash,
      projection_hash: projection.projectionHash,
      ranked_leaderboard_hash: projection.rankedLeaderboardHash,
      ranked_rows: projection.rankedRows,
      ranked_rows_hash: projection.rankedRowsHash,
      tie_cohorts: projection.tieCohorts,
      tie_cohorts_hash: projection.tieCohortsHash,
      complete: input.action !== 'canary' && resumableBatch.completeBeforeApply,
      pointer_lag:
        input.action === 'canary' ? selected.length : resumableBatch.pointerLag,
      ...(rawWatermark
        ? {
            watermark: {
              created_at: rawWatermark.createdAt,
              id: hashIdentity(rawWatermark.id),
            },
            projected_through: rawWatermark.createdAt,
          }
        : {}),
    };
    this.manifests.set(input.runId, {
      action: input.action,
      runId: input.runId,
      questId: String(input.quest._id),
      selected,
      projectionOnlyUsers,
      inspection,
      moneyBoundaryHash,
      rawWatermark,
      conversionSourceExhausted,
      operationalEvidenceHash,
    });
    return inspection;
  }

  async inspectRollback(
    artifact: QuestScoreOperatorApplyArtifact,
    runId: string,
  ): Promise<QuestScoreInspection> {
    const rows = await this.db()
      .collection<OperatorPreimage>(OPERATOR_PREIMAGE_COLLECTION)
      .find({ source_run_id: artifact.run_id })
      .sort({ sequence: -1 })
      .toArray();
    const compensated = await this.db()
      .collection(OPERATOR_ROLLBACK_COLLECTION)
      .countDocuments({ source_run_id: artifact.run_id });
    assertQuestScoreJournalEvidence(
      rows,
      artifact.journal_count,
      artifact.journal_manifest_hash,
    );
    if (rows.length === 0) {
      if (compensated > 0) {
        return {
          counts: {
            eligible: 0,
            excluded: 0,
            ambiguous: 0,
            quarantined: 0,
            events: 0,
            states: 0,
          },
          classification_hash: questScoreChecksum({
            source_run_id: artifact.run_id,
            status: 'already_compensated',
          }),
          complete: true,
          pointer_lag: 0,
        };
      }
      throw new Error('Source run has no immutable operator preimages.');
    }
    rows.forEach(assertQuestScoreJournalPreimagesIntact);
    const drift = await this.rollbackDrift(rows);
    const journalEvidence = questScoreJournalEvidence(rows);
    const inspection: QuestScoreInspection = {
      counts: {
        eligible: rows.length,
        excluded: 0,
        ambiguous: drift,
        quarantined: 0,
        events: rows.length,
        states: rows.length,
      },
      classification_hash: questScoreChecksum(
        rows.map((row) => ({
          journal_key: hashIdentity(row._id),
          kind: row.kind,
          source_event_key: row.source_event_key
            ? questScoreChecksum(row.source_event_key)
            : undefined,
          source_event_hash: row.source_event_hash,
          preimage_state_hash: row.preimage_state_hash,
          preimage_projection_hash: row.preimage_projection_hash,
          postimage_state_hash: row.postimage_state_hash,
          postimage_projection_hash: row.postimage_projection_hash,
        })),
      ),
      money_boundary_hash: rows[0]?.money_boundary_hash,
      journal_count: journalEvidence.journalCount,
      journal_manifest_hash: journalEvidence.journalManifestHash,
      complete: drift === 0,
      pointer_lag: drift,
    };
    this.manifests.set(runId, {
      action: 'rollback',
      runId,
      questId: artifact.quest_id,
      selected: [],
      projectionOnlyUsers: [],
      inspection,
      moneyBoundaryHash: rows[0]?.money_boundary_hash ?? '',
      conversionSourceExhausted: true,
      operationalEvidenceHash: '',
    });
    return inspection;
  }

  async applyBatch(
    plan: QuestScoreOperationPlan,
    session: MongoClientSession,
  ): Promise<QuestScoreInspection> {
    const manifest = this.requireManifest(plan);
    await this.assertOperationalManifestCurrent(plan, manifest, session);
    if (
      manifest.inspection.counts.ambiguous > 0 ||
      manifest.inspection.counts.quarantined > 0
    ) {
      throw new Error(
        'Quest score batch contains ambiguous or quarantined sources.',
      );
    }
    if (plan.action === 'reconcile') {
      await this.assertReconciliationManifestCurrent(manifest, session);
    }
    const beforeBoundary = await this.moneyBoundaryHash(
      manifest.selected,
      session,
      manifest.projectionOnlyUsers,
    );
    if (beforeBoundary !== manifest.moneyBoundaryHash) {
      throw new Error('Point/wallet/cashback boundary drifted before apply.');
    }

    let sequence = 0;
    for (const candidate of manifest.selected) {
      const prepared = candidate.prepared;
      if (!prepared) {
        throw new Error('Quest score candidate was not prepared.');
      }
      if (prepared.outcome === 'superseded') {
        throw new Error('Quest score source was superseded before apply.');
      }
      if (prepared.outcome !== 'apply') continue;
      sequence += await this.applyCanaryCandidateWithJournal(
        candidate,
        prepared,
        plan,
        sequence,
        beforeBoundary,
        session,
      );
    }
    if (manifest.projectionOnlyUsers.length > 0) {
      const quest = await this.questModel
        .findById(plan.quest_id, null, {
          session: session as unknown as MongooseClientSession,
        })
        .lean();
      if (!quest) throw new Error('Quest disappeared before point projection.');
      for (const userId of manifest.projectionOnlyUsers) {
        const projectionCollection = this.db().collection(
          'quest_user_score_projections',
        );
        const projectionFilter = {
          quest_id: new Types.ObjectId(plan.quest_id),
          user_id: userId,
          projection_version: QUEST_SCORE_POLICY_VERSION,
        };
        const preimageProjection = await projectionCollection.findOne(
          projectionFilter,
          { session },
        );
        await this.scoreService.rebuildUserProjectionInSession(
          quest as Quest & { _id?: unknown },
          userId,
          QUEST_SCORE_POLICY_VERSION,
          new Date(),
          session as unknown as MongooseClientSession,
        );
        const postimageProjection = await projectionCollection.findOne(
          projectionFilter,
          { session },
        );
        if (!postimageProjection) {
          throw new Error('Point-only projection postimage was not created.');
        }
        await this.db()
          .collection(OPERATOR_PREIMAGE_COLLECTION)
          .insertOne(
            buildProjectionOnlyPreimageJournal({
              sourceRunId: plan.run_id,
              sequence,
              questId: new Types.ObjectId(plan.quest_id),
              userId,
              preimageProjection,
              postimageProjection,
              moneyBoundaryHash: beforeBoundary,
              createdAt: new Date(),
            }),
            { session },
          );
        sequence += 1;
      }
    }
    const afterBoundary = await this.moneyBoundaryHash(
      manifest.selected,
      session,
      manifest.projectionOnlyUsers,
    );
    if (afterBoundary !== beforeBoundary) {
      throw new Error('Quest score batch crossed the money boundary.');
    }
    await this.db()
      .collection(OPERATOR_CURSOR_COLLECTION)
      .insertOne(
        {
          run_id: plan.run_id,
          quest_id: new Types.ObjectId(plan.quest_id),
          action: plan.action,
          projection_version: QUEST_SCORE_POLICY_VERSION,
          source_high_water: manifest.rawWatermark
            ? {
                created_at: manifest.rawWatermark.createdAt,
                id: manifest.rawWatermark.id,
              }
            : null,
          conversion_source_exhausted: manifest.conversionSourceExhausted,
          source_manifest_hash: manifest.inspection.source_manifest_hash,
          classification_hash: manifest.inspection.classification_hash,
          money_boundary_hash: beforeBoundary,
          money_scope_conversion_ids: manifest.selected.map(
            (candidate) => candidate.conversion._id,
          ),
          money_scope_user_ids: uniqueObjectIds(
            manifest.selected
              .map((candidate) => candidate.conversion.user_id)
              .filter((value): value is Types.ObjectId => Boolean(value))
              .concat(manifest.projectionOnlyUsers),
          ),
          created_at: new Date(),
        },
        { session },
      );
    const [postProjection, postCounts, journalRows] = await Promise.all([
      this.projectionEvidence(session),
      this.currentEventStateCounts(session),
      this.db()
        .collection<OperatorPreimage>(OPERATOR_PREIMAGE_COLLECTION)
        .find({ source_run_id: plan.run_id }, { session })
        .sort({ sequence: 1, _id: 1 })
        .toArray(),
    ]);
    const journalEvidence = questScoreJournalEvidence(journalRows);
    return buildAppliedQuestScoreInspection(
      manifest.inspection,
      postProjection,
      postCounts,
      manifest.selected.length + manifest.projectionOnlyUsers.length,
      plan.action,
      afterBoundary,
      journalEvidence,
    );
  }

  async rollbackBatch(
    artifact: QuestScoreOperatorApplyArtifact,
    plan: QuestScoreOperationPlan,
    session: MongoClientSession,
  ): Promise<QuestScoreInspection> {
    const rows = await this.db()
      .collection<OperatorPreimage>(OPERATOR_PREIMAGE_COLLECTION)
      .find({ source_run_id: artifact.run_id }, { session })
      .sort({ sequence: -1 })
      .toArray();
    assertQuestScoreJournalEvidence(
      rows,
      artifact.journal_count,
      artifact.journal_manifest_hash,
    );
    if (rows.length === 0) {
      const compensated = await this.db()
        .collection(OPERATOR_ROLLBACK_COLLECTION)
        .countDocuments({ source_run_id: artifact.run_id }, { session });
      if (compensated > 0) {
        return {
          counts: {
            eligible: 0,
            excluded: 0,
            ambiguous: 0,
            quarantined: 0,
            events: 0,
            states: 0,
          },
          classification_hash: questScoreChecksum({
            source_run_id: artifact.run_id,
            status: 'already_compensated',
          }),
          complete: true,
          pointer_lag: 0,
        };
      }
      throw new Error('Source run has no rollback preimages.');
    }
    rows.forEach(assertQuestScoreJournalPreimagesIntact);
    const drift = await this.rollbackDrift(rows, session);
    if (drift > 0) {
      throw new Error('Quest score rollback postimage drifted.');
    }
    const beforeBoundary = await this.moneyBoundaryHashForSourceRun(
      artifact.run_id,
      rows,
      session,
    );
    if (
      rows.some((row) => row.money_boundary_hash !== beforeBoundary) ||
      this.manifests.get(plan.run_id)?.inspection.classification_hash !==
        plan.inspection.classification_hash
    ) {
      throw new Error('Quest score rollback evidence drifted before apply.');
    }

    for (const row of rows) {
      await this.restoreJournalRow(row, artifact, plan, session);
    }
    await this.compensateSourceCursor(artifact, plan, session);
    const afterBoundary = await this.moneyBoundaryHashForSourceRun(
      artifact.run_id,
      rows,
      session,
    );
    if (afterBoundary !== beforeBoundary) {
      throw new Error('Quest score rollback crossed the money boundary.');
    }
    return {
      counts: {
        eligible: rows.length,
        excluded: 0,
        ambiguous: 0,
        quarantined: 0,
        events: rows.length,
        states: rows.length,
      },
      classification_hash: plan.inspection.classification_hash,
      money_boundary_hash: afterBoundary,
      complete: true,
      pointer_lag: 0,
    };
  }

  private assertRuntimeEnabled(quest: QuestScoreQuestSnapshot): void {
    if (provisionalScoreMode() === 'off') {
      throw new Error('QUEST_PROVISIONAL_SCORE_MODE must be shadow or live.');
    }
    if (
      !provisionalScoreQuestIds().has(CURRENT_QUEST_SCORE_SCOPE.quest_id) ||
      String(quest._id) !== CURRENT_QUEST_SCORE_SCOPE.quest_id
    ) {
      throw new Error('Current Quest is not explicitly allowlisted.');
    }
  }

  private async operationalEvidenceHash(
    quest: QuestScoreQuestSnapshot,
    session?: MongoClientSession,
  ): Promise<string> {
    const offers = await this.db()
      .collection<QuestScoreFallbackOfferEvidenceRow>('offers')
      .find(
        {
          extra_point: { $gt: 1 },
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
        },
        {
          session,
          projection: {
            _id: 1,
            merchant_id: 1,
            extra_point: 1,
            disabled: 1,
            status: 1,
          },
        },
      )
      .toArray();
    return questScoreOperationalEvidenceHash(quest, offers);
  }

  private async assertOperationalManifestCurrent(
    plan: QuestScoreOperationPlan,
    manifest: RuntimeManifest,
    session: MongoClientSession,
  ): Promise<void> {
    const quest = (await this.db()
      .collection('quests')
      .findOne(
        { _id: new Types.ObjectId(plan.quest_id) },
        {
          session,
          projection: {
            _id: 1,
            start_date: 1,
            end_date: 1,
            status: 1,
            reward_model: 1,
            reward_status: 1,
            reward_distribution_mode: 1,
            reward_distribution_delay_days: 1,
            reward_distribution_scheduled_at: 1,
            rewards: 1,
            tasks: 1,
            task_v2_state_frozen_at: 1,
            legacy_payout_reconciliation_status: 1,
            legacy_payout_config_checksum: 1,
            legacy_payout_resolution_started_at: 1,
            legacy_special_point_completed_at: 1,
            legacy_rank_payout_completed_at: 1,
            provisional_scoring: 1,
          },
        },
      )) as QuestScoreQuestSnapshot | null;
    if (
      !quest ||
      questScoreOperationalPreimageHash(quest) !==
        plan.operational_preimage_hash ||
      (await this.operationalEvidenceHash(quest, session)) !==
        manifest.operationalEvidenceHash
    ) {
      throw new Error(
        'Quest scoring economics or window drifted before batch apply.',
      );
    }
  }

  private async assertReconciliationManifestCurrent(
    manifest: RuntimeManifest,
    session: MongoClientSession,
  ): Promise<void> {
    const expectedCompletedAt = new Date(
      String(
        manifest.inspection.authoritative_reconciliation_completed_at ?? '',
      ),
    );
    if (Number.isNaN(expectedCompletedAt.getTime())) {
      throw new Error(
        'Authoritative reconciliation manifest has no valid cycle timestamp.',
      );
    }
    const lease = await this.db()
      .collection('quest_provisional_score_leases')
      .findOne(
        {
          lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
        },
        { session },
      );
    assertQuestScoreReconciliationLeaseCurrent(
      lease,
      expectedCompletedAt,
      new Date(),
    );
    const quest = await this.questModel
      .findById(manifest.questId)
      .session(session as unknown as MongooseClientSession)
      .lean();
    if (!quest) {
      throw new Error('Quest disappeared before reconciliation apply.');
    }
    const questSnapshot = quest as unknown as QuestScoreQuestSnapshot;
    const all = await this.loadInWindowCandidates(questSnapshot, session);
    const gaps = await this.candidatesForAction(
      'gap-scan',
      all,
      questSnapshot,
      session,
    );
    const pointOnly = await this.missingLegacyProjectionUsers(
      questSnapshot,
      session,
    );
    const [projection, counts, pendingJobs, failedJobs, quarantine] =
      await Promise.all([
        this.projectionEvidence(session),
        this.currentEventStateCounts(session),
        this.db()
          .collection('quest_provisional_score_jobs')
          .countDocuments(
            {
              quest_id: new Types.ObjectId(manifest.questId),
              status: { $in: ['pending', 'leased', 'retryable'] },
            },
            { session },
          ),
        this.db()
          .collection('quest_provisional_score_jobs')
          .countDocuments(
            {
              quest_id: new Types.ObjectId(manifest.questId),
              status: 'retryable',
            },
            { session },
          ),
        this.db()
          .collection('quest_provisional_score_jobs')
          .countDocuments(
            {
              quest_id: new Types.ObjectId(manifest.questId),
              status: 'quarantined',
            },
            { session },
          ),
      ]);
    const moneyBoundaryHash = await this.moneyBoundaryHash([], session, []);
    const pointerLag = gaps.length + pointOnly.length + pendingJobs;
    const manifestHashes = questScoreReconciliationManifestHashes({
      completedAt: expectedCompletedAt,
      gaps,
      all,
      pointOnlyUserIds: pointOnly,
      pendingJobs,
      failedJobs,
      quarantine,
      operationalEvidenceHash: manifest.operationalEvidenceHash,
    });
    const current = {
      counts: {
        eligible: 0,
        excluded: 0,
        ambiguous: 0,
        quarantined: quarantine,
        events: counts.events,
        states: counts.states,
      },
      classification_hash: manifestHashes.classificationHash,
      source_manifest_hash: manifestHashes.sourceManifestHash,
      money_boundary_hash: moneyBoundaryHash,
      projection_hash: projection.projectionHash,
      ranked_leaderboard_hash: projection.rankedLeaderboardHash,
      ranked_rows_hash: projection.rankedRowsHash,
      tie_cohorts_hash: projection.tieCohortsHash,
      complete: pointerLag === 0 && failedJobs === 0 && quarantine === 0,
      pointer_lag: pointerLag,
      failed_jobs: failedJobs,
      unexplained_quarantine: quarantine,
      authoritative_reconciliation_completed_at:
        expectedCompletedAt.toISOString(),
    };
    const expected = {
      counts: manifest.inspection.counts,
      classification_hash: manifest.inspection.classification_hash,
      source_manifest_hash: manifest.inspection.source_manifest_hash,
      money_boundary_hash: manifest.inspection.money_boundary_hash,
      projection_hash: manifest.inspection.projection_hash,
      ranked_leaderboard_hash: manifest.inspection.ranked_leaderboard_hash,
      ranked_rows_hash: manifest.inspection.ranked_rows_hash,
      tie_cohorts_hash: manifest.inspection.tie_cohorts_hash,
      complete: manifest.inspection.complete,
      pointer_lag: manifest.inspection.pointer_lag,
      failed_jobs: manifest.inspection.failed_jobs,
      unexplained_quarantine: manifest.inspection.unexplained_quarantine,
      authoritative_reconciliation_completed_at:
        expectedCompletedAt.toISOString(),
    };
    assertQuestScoreReconciliationEvidenceCurrent(expected, current);
  }

  private async loadInWindowCandidates(
    quest: QuestScoreQuestSnapshot,
    session?: MongoClientSession,
  ): Promise<RuntimeCandidate[]> {
    const config = quest.provisional_scoring;
    if (!config) throw new Error('Quest provisional scoring is not activated.');
    const query = this.conversionModel
      .find({
        datetime_conversion: {
          $gte: new Date(CURRENT_QUEST_SCORE_SCOPE.window_start_at),
          $lt: new Date(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at),
        },
      })
      .select(
        '_id conversion_id provider_conversion_id provider_account source network_account user_id conversion_status datetime_conversion currency sale_amount payout merchant_id flagged flag_reason quest_synthetic_reward lifecycle_transition_version updatedAt',
      )
      .sort({ datetime_conversion: 1, _id: 1 });
    if (session) {
      query.session(session as unknown as MongooseClientSession);
    }
    const rows = (await query.lean()) as unknown as SourceConversion[];
    return rows.map((conversion) => {
      const observedAt = questScoreDurableConversionObservedAt(
        conversion.updatedAt,
        conversion.datetime_conversion,
      );
      if (!observedAt) {
        return {
          conversion,
          sourcePayloadHash: this.coordinator.sourcePayloadHash(conversion),
          classification: 'quarantined',
          normalizedStatus: safeCode(
            String(conversion.conversion_status ?? 'unknown'),
          ),
          reason: 'invalid_conversion_observed_at',
          quarantineCode: 'invalid_conversion_observed_at',
        };
      }
      const result = classifyQuestScoreCandidate(
        {
          status: conversion.conversion_status,
          conversion_at: conversion.datetime_conversion,
          observed_at: observedAt,
          user_id: conversion.user_id,
          sale_amount: conversion.sale_amount,
          payout: conversion.payout,
          flagged: conversion.flagged,
          flag_reason: conversion.flag_reason,
          synthetic: conversion.quest_synthetic_reward,
        },
        {
          window_start_at: new Date(config.window_start_at),
          window_end_exclusive_at: new Date(config.window_end_exclusive_at),
          arrival_grace_end_at: new Date(config.arrival_grace_end_at),
        },
      );
      return {
        conversion,
        sourcePayloadHash: this.coordinator.sourcePayloadHash(conversion),
        observedAt,
        classification: result.classification,
        normalizedStatus: result.normalized_status,
        reason: result.reason,
      };
    });
  }

  private async candidatesForAction(
    action: QuestScoreAction,
    all: RuntimeCandidate[],
    quest: QuestScoreQuestSnapshot,
    session?: MongoClientSession,
  ): Promise<RuntimeCandidate[]> {
    if (action === 'canary' || action === 'backfill') return all;
    if (action === 'resume') {
      return questScoreResumeSourceCandidates(
        all,
        (await this.latestBackfillCursor(
          quest,
          session,
        )) as QuestScoreSourceCursor | null,
      );
    }
    if (action === 'gap-scan') {
      const query = this.stateModel
        .find({
          quest_id: new Types.ObjectId(String(quest._id)),
          projection_version: QUEST_SCORE_POLICY_VERSION,
        })
        .select('conversion_id source_payload_hash');
      if (session) {
        query.session(session as unknown as MongooseClientSession);
      }
      const states = await query.lean();
      const byConversion = new Map(
        states.map((state) => [
          String(state.conversion_id),
          state.source_payload_hash,
        ]),
      );
      return all.filter(
        (candidate) =>
          byConversion.get(String(candidate.conversion._id)) !==
          candidate.sourcePayloadHash,
      );
    }
    throw new Error(`Unsupported candidate action ${action}`);
  }

  private async latestBackfillCursor(
    quest: QuestScoreQuestSnapshot,
    session?: MongoClientSession,
  ): Promise<MongoDocument | null> {
    return this.db()
      .collection(OPERATOR_CURSOR_COLLECTION)
      .findOne(
        {
          quest_id: new Types.ObjectId(String(quest._id)),
          action: { $in: ['backfill', 'resume'] },
          rolled_back_at: { $exists: false },
        },
        { sort: { created_at: -1 }, session },
      );
  }

  private async compensateSourceCursor(
    artifact: QuestScoreOperatorApplyArtifact,
    plan: QuestScoreOperationPlan,
    session: MongoClientSession,
  ): Promise<void> {
    const collection = this.db().collection(OPERATOR_CURSOR_COLLECTION);
    const cursor = await collection.findOne(
      {
        run_id: artifact.run_id,
        quest_id: new Types.ObjectId(artifact.quest_id),
        rolled_back_at: { $exists: false },
      },
      { session },
    );
    if (!cursor) {
      throw new Error(
        'Quest score rollback source cursor is missing or already compensated.',
      );
    }
    const latest = await collection.findOne(
      {
        quest_id: new Types.ObjectId(artifact.quest_id),
        rolled_back_at: { $exists: false },
      },
      { sort: { created_at: -1 }, session },
    );
    if (!latest || String(latest._id) !== String(cursor._id)) {
      throw new Error(
        'Quest score rollback source has a later active cursor dependency.',
      );
    }
    const cursorResult = await collection.updateOne(
      {
        _id: cursor._id,
        rolled_back_at: { $exists: false },
      },
      {
        $set: {
          rolled_back_at: new Date(),
          rollback_run_id: plan.run_id,
        },
      },
      { session },
    );
    if (cursorResult.modifiedCount !== 1) {
      throw new Error('Quest score rollback cursor CAS was lost.');
    }
  }

  private async annotateCurrentScoreState(
    candidates: RuntimeCandidate[],
    quest: QuestScoreQuestSnapshot,
  ): Promise<void> {
    const states = await this.stateModel
      .find({
        quest_id: new Types.ObjectId(String(quest._id)),
        projection_version: QUEST_SCORE_POLICY_VERSION,
        conversion_id: {
          $in: candidates.map((candidate) => candidate.conversion._id),
        },
      })
      .select('conversion_id score_active')
      .lean();
    const byConversion = new Map(
      states.map((state) => [String(state.conversion_id), state]),
    );
    for (const candidate of candidates) {
      const state = byConversion.get(String(candidate.conversion._id));
      candidate.hasCurrentScoreState = Boolean(state);
      candidate.currentScoreActive = state?.score_active === true;
    }
  }

  private async annotateLegacyPurchasePointEvidence(
    candidates: RuntimeCandidate[],
  ): Promise<void> {
    const candidatesByConversion = new Map<number, RuntimeCandidate[]>();
    for (const candidate of candidates) {
      const conversionId = Number(candidate.conversion.conversion_id);
      if (!Number.isSafeInteger(conversionId) || conversionId <= 0) {
        candidate.quarantineCode = 'invalid_legacy_conversion_identity';
        continue;
      }
      const rows = candidatesByConversion.get(conversionId) ?? [];
      rows.push(candidate);
      candidatesByConversion.set(conversionId, rows);
    }
    for (const rows of candidatesByConversion.values()) {
      if (rows.length <= 1) continue;
      for (const candidate of rows) {
        candidate.quarantineCode = 'ambiguous_legacy_conversion_identity';
      }
    }
    const conversionIds = [...candidatesByConversion.entries()]
      .filter(([, rows]) => rows.length === 1)
      .map(([conversionId]) => conversionId);
    if (conversionIds.length === 0) return;
    const points = await this.db()
      .collection<{
        _id?: unknown;
        conversion_id?: unknown;
        user_id?: unknown;
        point?: unknown;
      }>('points')
      .find(
        {
          conversion_id: { $in: conversionIds },
          action: 'purchase',
          type: 'add',
        },
        {
          projection: {
            _id: 1,
            conversion_id: 1,
            user_id: 1,
            point: 1,
          },
        },
      )
      .sort({ conversion_id: 1, _id: 1 })
      .toArray();
    const byConversion = new Map<number, typeof points>();
    for (const point of points) {
      const conversionId = Number(point.conversion_id);
      if (!Number.isSafeInteger(conversionId)) continue;
      const rows = byConversion.get(conversionId) ?? [];
      rows.push(point);
      byConversion.set(conversionId, rows);
    }
    for (const candidate of candidates) {
      const rows =
        byConversion.get(Number(candidate.conversion.conversion_id)) ?? [];
      if (rows.length > 1) {
        candidate.quarantineCode = 'ambiguous_legacy_purchase_points';
        continue;
      }
      if (rows.length === 0) {
        candidate.hasLegacyPurchasePoint = false;
        continue;
      }
      if (
        !candidate.conversion.user_id ||
        String(rows[0].user_id ?? '') !== String(candidate.conversion.user_id)
      ) {
        candidate.quarantineCode = 'conflicting_legacy_point_attribution';
        continue;
      }
      const score = Number(rows[0].point);
      if (
        !Types.ObjectId.isValid(String(rows[0]._id ?? '')) ||
        !Number.isSafeInteger(score) ||
        score <= 0
      ) {
        candidate.quarantineCode = 'invalid_legacy_purchase_points';
        continue;
      }
      candidate.hasLegacyPurchasePoint = true;
      candidate.legacyPurchasePointId = new Types.ObjectId(String(rows[0]._id));
      candidate.legacyPurchaseScore = score;
    }
  }

  private async inspectReconciliation(input: {
    action: QuestScoreAction;
    quest: QuestScoreQuestSnapshot;
    runId: string;
  }): Promise<RuntimeManifest> {
    const db = this.db();
    const lease = await db.collection('quest_provisional_score_leases').findOne(
      {
        lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
      },
      {
        projection: {
          owner_token: 0,
        },
      },
    );
    const completedAt =
      lease?.last_reconciliation_at instanceof Date
        ? lease.last_reconciliation_at
        : null;
    const leaseComplete =
      completedAt &&
      !lease?.reconciliation_cursor_id &&
      !lease?.reconciliation_high_water_id &&
      !lease?.last_error_code &&
      (!lease?.backoff_until ||
        new Date(lease.backoff_until as Date).getTime() <= Date.now());
    if (!leaseComplete) {
      throw new Error(
        'Authoritative reconciliation lease has no complete clean cycle.',
      );
    }
    const reusedCycle = await db
      .collection('quest_conversion_score_operations')
      .findOne({
        action: 'reconcile',
        status: 'completed',
        authoritative_reconciliation_completed_at: completedAt,
      });
    assertUniqueAuthoritativeReconciliationCycle(reusedCycle);
    const all = await this.loadInWindowCandidates(input.quest);
    const gaps = await this.candidatesForAction('gap-scan', all, input.quest);
    const pointOnly = await this.missingLegacyProjectionUsers(input.quest);
    const [projection, counts, pendingJobs, failedJobs, quarantine] =
      await Promise.all([
        this.projectionEvidence(),
        this.currentEventStateCounts(),
        db.collection('quest_provisional_score_jobs').countDocuments({
          quest_id: new Types.ObjectId(String(input.quest._id)),
          status: { $in: ['pending', 'leased', 'retryable'] },
        }),
        db.collection('quest_provisional_score_jobs').countDocuments({
          quest_id: new Types.ObjectId(String(input.quest._id)),
          status: 'retryable',
        }),
        db.collection('quest_provisional_score_jobs').countDocuments({
          quest_id: new Types.ObjectId(String(input.quest._id)),
          status: 'quarantined',
        }),
      ]);
    const [moneyBoundaryHash, operationalEvidenceHash] = await Promise.all([
      this.moneyBoundaryHash([], undefined, []),
      this.operationalEvidenceHash(input.quest),
    ]);
    const pointerLag = gaps.length + pointOnly.length + pendingJobs;
    const manifestHashes = questScoreReconciliationManifestHashes({
      completedAt,
      gaps,
      all,
      pointOnlyUserIds: pointOnly,
      pendingJobs,
      failedJobs,
      quarantine,
      operationalEvidenceHash,
    });
    const inspection: QuestScoreInspection = {
      counts: {
        eligible: 0,
        excluded: 0,
        ambiguous: 0,
        quarantined: quarantine,
        events: counts.events,
        states: counts.states,
      },
      classification_hash: manifestHashes.classificationHash,
      source_manifest_hash: manifestHashes.sourceManifestHash,
      money_boundary_hash: moneyBoundaryHash,
      projection_hash: projection.projectionHash,
      ranked_leaderboard_hash: projection.rankedLeaderboardHash,
      ranked_rows: projection.rankedRows,
      ranked_rows_hash: projection.rankedRowsHash,
      tie_cohorts: projection.tieCohorts,
      tie_cohorts_hash: projection.tieCohortsHash,
      complete: pointerLag === 0 && failedJobs === 0 && quarantine === 0,
      pointer_lag: pointerLag,
      failed_jobs: failedJobs,
      unexplained_quarantine: quarantine,
      projected_through: completedAt,
      authoritative_reconciliation_completed_at: completedAt,
    };
    return {
      action: input.action,
      runId: input.runId,
      questId: String(input.quest._id),
      selected: [],
      projectionOnlyUsers: [],
      inspection,
      moneyBoundaryHash,
      conversionSourceExhausted: true,
      operationalEvidenceHash,
    };
  }

  private async prepareCandidates(
    candidates: RuntimeCandidate[],
    quest: QuestScoreQuestSnapshot,
  ): Promise<void> {
    for (const candidate of candidates) {
      if (candidate.quarantineCode) continue;
      if (!candidate.observedAt) {
        candidate.quarantineCode = 'invalid_conversion_observed_at';
        continue;
      }
      const transitionVersion = Number(
        candidate.conversion.lifecycle_transition_version,
      );
      try {
        const prepared = await this.scoreService.prepare({
          quest_id: new Types.ObjectId(String(quest._id)),
          conversion_id: new Types.ObjectId(String(candidate.conversion._id)),
          source_payload_hash: candidate.sourcePayloadHash,
          observed_at: candidate.observedAt,
          source_authoritative: true,
          ...(Number.isSafeInteger(transitionVersion) && transitionVersion > 0
            ? { source_transition_version: transitionVersion }
            : {}),
        } as QuestProvisionalScoreJobDocument);
        candidate.prepared = prepared;
        const freshLegacyEvidence =
          candidate.hasCurrentScoreState !== true &&
          candidate.hasLegacyPurchasePoint === true;
        if (
          freshLegacyEvidence &&
          candidate.normalizedStatus === 'rejected' &&
          (prepared.outcome !== 'apply' || prepared.score_active)
        ) {
          candidate.quarantineCode = 'legacy_canary_rehearsal_unavailable';
        }
        if (
          freshLegacyEvidence &&
          candidate.normalizedStatus !== 'rejected' &&
          (prepared.outcome !== 'apply' ||
            !prepared.score_active ||
            prepared.score !== candidate.legacyPurchaseScore)
        ) {
          candidate.quarantineCode = 'legacy_purchase_score_drift';
        }
      } catch (error) {
        if (!(error instanceof QuestProvisionalScoreQuarantineError)) {
          throw error;
        }
        candidate.quarantineCode = safeCode(error.code);
      }
    }
  }

  private requireManifest(plan: QuestScoreOperationPlan): RuntimeManifest {
    const manifest = this.manifests.get(plan.run_id);
    if (
      !manifest ||
      manifest.action !== plan.action ||
      manifest.questId !== plan.quest_id ||
      manifest.inspection.classification_hash !==
        plan.inspection.classification_hash ||
      manifest.inspection.source_manifest_hash !==
        plan.inspection.source_manifest_hash
    ) {
      throw new Error('Quest score apply manifest is missing or drifted.');
    }
    return manifest;
  }

  private async applyCanaryCandidateWithJournal(
    candidate: RuntimeCandidate,
    prepared: PreparedApply,
    plan: QuestScoreOperationPlan,
    sequence: number,
    moneyBoundaryHash: string,
    session: MongoClientSession,
  ): Promise<number> {
    const rehearseLegacyRemoval =
      plan.action === 'canary' &&
      candidate.normalizedStatus === 'rejected' &&
      candidate.hasCurrentScoreState !== true &&
      candidate.hasLegacyPurchasePoint === true;
    if (!rehearseLegacyRemoval) {
      await this.applyPreparedWithJournal(
        prepared,
        plan,
        sequence,
        moneyBoundaryHash,
        session,
      );
      return 1;
    }
    if (
      prepared.score_active ||
      !candidate.legacyPurchasePointId ||
      !candidate.legacyPurchaseScore
    ) {
      throw new Error(
        'Rejected-stale canary rehearsal evidence is incomplete.',
      );
    }
    await this.seedLegacyCanaryActiveStateWithJournal(
      candidate,
      prepared,
      plan,
      sequence,
      moneyBoundaryHash,
      session,
    );
    const removal = await this.applyPreparedWithJournal(
      prepared,
      plan,
      sequence + 1,
      moneyBoundaryHash,
      session,
    );
    if (
      removal.outcome !== 'applied' ||
      removal.delta !== -candidate.legacyPurchaseScore
    ) {
      throw new Error(
        'Rejected-stale canary did not prove the exact negative transition.',
      );
    }
    const replay = await this.scoreService.applyPreparedInSession(
      prepared,
      session as unknown as MongooseClientSession,
    );
    if (replay.outcome !== 'duplicate' || replay.delta !== 0) {
      throw new Error('Rejected-stale canary idempotent replay proof failed.');
    }
    return 2;
  }

  private async seedLegacyCanaryActiveStateWithJournal(
    candidate: RuntimeCandidate,
    prepared: PreparedApply,
    plan: QuestScoreOperationPlan,
    sequence: number,
    moneyBoundaryHash: string,
    session: MongoClientSession,
  ): Promise<void> {
    if (
      !candidate.legacyPurchasePointId ||
      !candidate.legacyPurchaseScore ||
      !candidate.observedAt
    ) {
      throw new Error('Legacy canary seed evidence is incomplete.');
    }
    const db = this.db();
    const stateCollection = db.collection('quest_conversion_score_states');
    const projectionCollection = db.collection('quest_user_score_projections');
    const stateFilter = {
      quest_id: prepared.quest_id,
      conversion_id: prepared.conversion_id,
      projection_version: prepared.projection_version,
    };
    const projectionFilter = {
      quest_id: prepared.quest_id,
      user_id: prepared.user_id,
      projection_version: prepared.projection_version,
    };
    const [preimageState, preimageProjection, point, quest] = await Promise.all(
      [
        stateCollection.findOne(stateFilter, { session }),
        projectionCollection.findOne(projectionFilter, { session }),
        db
          .collection('points')
          .findOne({ _id: candidate.legacyPurchasePointId }, { session }),
        this.questModel
          .findById(prepared.quest_id, null, {
            session: session as unknown as MongooseClientSession,
          })
          .lean(),
      ],
    );
    if (preimageState) {
      throw new Error('Legacy canary seed found a drifted provisional state.');
    }
    if (
      !point ||
      Number(point.conversion_id) !==
        Number(candidate.conversion.conversion_id) ||
      String(point.user_id ?? '') !== String(prepared.user_id) ||
      Number(point.point) !== candidate.legacyPurchaseScore ||
      point.action !== 'purchase' ||
      point.type !== 'add'
    ) {
      throw new Error('Legacy canary Point evidence drifted before apply.');
    }
    if (!quest) {
      throw new Error('Quest disappeared before legacy canary rehearsal.');
    }
    const seed = buildQuestScoreLegacyCanarySeed({
      planRunId: plan.run_id,
      legacyPointId: candidate.legacyPurchasePointId,
      legacyScore: candidate.legacyPurchaseScore,
      observedAt: candidate.observedAt,
      prepared,
    });
    await this.eventModel.create([seed.event as never], {
      session: session as unknown as MongooseClientSession,
    });
    await this.stateModel.create([seed.state as never], {
      session: session as unknown as MongooseClientSession,
    });
    await this.scoreService.rebuildUserProjectionInSession(
      quest as Quest & { _id?: unknown },
      prepared.user_id,
      prepared.projection_version,
      candidate.observedAt,
      session as unknown as MongooseClientSession,
    );
    const [postimageState, postimageProjection, sourceEvent] =
      await Promise.all([
        stateCollection.findOne(stateFilter, { session }),
        projectionCollection.findOne(projectionFilter, { session }),
        db
          .collection('quest_conversion_score_events')
          .findOne({ event_key: seed.eventKey }, { session }),
      ]);
    if (!postimageState || !postimageProjection || !sourceEvent) {
      throw new Error('Legacy canary seed journal could not be proven.');
    }
    await db.collection(OPERATOR_PREIMAGE_COLLECTION).insertOne(
      {
        source_run_id: plan.run_id,
        sequence,
        kind: 'conversion',
        quest_id: prepared.quest_id,
        projection_version: prepared.projection_version,
        conversion_id: prepared.conversion_id,
        user_id: prepared.user_id,
        source_event_key: seed.eventKey,
        source_event_hash: questScoreChecksum(sourceEvent),
        preimage_state: preimageState,
        preimage_state_hash: questScoreChecksum(preimageState),
        preimage_projection: preimageProjection,
        preimage_projection_hash: questScoreChecksum(preimageProjection),
        postimage_state_hash: questScoreChecksum(postimageState),
        postimage_projection_hash: questScoreChecksum(postimageProjection),
        money_boundary_hash: moneyBoundaryHash,
        created_at: new Date(),
      },
      { session },
    );
  }

  private async applyPreparedWithJournal(
    prepared: PreparedApply,
    plan: QuestScoreOperationPlan,
    sequence: number,
    moneyBoundaryHash: string,
    session: MongoClientSession,
  ): Promise<QuestScoreApplyResult> {
    const db = this.db();
    const stateCollection = db.collection('quest_conversion_score_states');
    const projectionCollection = db.collection('quest_user_score_projections');
    const stateFilter = {
      quest_id: prepared.quest_id,
      conversion_id: prepared.conversion_id,
      projection_version: prepared.projection_version,
    };
    const projectionFilter = {
      quest_id: prepared.quest_id,
      user_id: prepared.user_id,
      projection_version: prepared.projection_version,
    };
    const [preimageState, preimageProjection] = await Promise.all([
      stateCollection.findOne(stateFilter, { session }),
      projectionCollection.findOne(projectionFilter, { session }),
    ]);
    const result = await this.scoreService.applyPreparedInSession(
      prepared,
      session as unknown as MongooseClientSession,
    );
    if (result.outcome !== 'applied') return result;
    const [postimageState, postimageProjection, sourceEvent] =
      await Promise.all([
        stateCollection.findOne(stateFilter, { session }),
        projectionCollection.findOne(projectionFilter, { session }),
        db.collection('quest_conversion_score_events').findOne(
          {
            quest_id: prepared.quest_id,
            conversion_id: prepared.conversion_id,
            projection_version: prepared.projection_version,
            source_payload_hash: prepared.source_payload_hash,
          },
          { session, sort: { createdAt: -1, _id: -1 } },
        ),
      ]);
    if (!postimageState || !postimageProjection || !sourceEvent) {
      throw new Error('Quest score postimage journal could not be proven.');
    }
    await db.collection(OPERATOR_PREIMAGE_COLLECTION).insertOne(
      {
        source_run_id: plan.run_id,
        sequence,
        kind: 'conversion',
        quest_id: prepared.quest_id,
        projection_version: prepared.projection_version,
        conversion_id: prepared.conversion_id,
        user_id: prepared.user_id,
        source_event_key: sourceEvent.event_key,
        source_event_hash: questScoreChecksum(sourceEvent),
        preimage_state: preimageState,
        preimage_state_hash: questScoreChecksum(preimageState),
        preimage_projection: preimageProjection,
        preimage_projection_hash: questScoreChecksum(preimageProjection),
        postimage_state_hash: questScoreChecksum(postimageState),
        postimage_projection_hash: questScoreChecksum(postimageProjection),
        money_boundary_hash: moneyBoundaryHash,
        created_at: new Date(),
      },
      { session },
    );
    return result;
  }

  private async rollbackDrift(
    rows: OperatorPreimage[],
    session?: MongoClientSession,
  ): Promise<number> {
    let drift = 0;
    const newerStatePreimages = new Map<string, string>();
    const newerProjectionPreimages = new Map<string, string>();
    const newestFirst = [...rows].sort(
      (left, right) => right.sequence - left.sequence,
    );
    for (const row of newestFirst) {
      const conversionKey = [
        row.quest_id,
        row.projection_version,
        row.conversion_id ?? '',
      ].join(':');
      const mustCheckState =
        row.kind === 'conversion' && !newerStatePreimages.has(conversionKey);
      const userKey = [row.quest_id, row.projection_version, row.user_id].join(
        ':',
      );
      const mustCheckProjection = !newerProjectionPreimages.has(userKey);
      const [state, projection] = await Promise.all([
        mustCheckState
          ? this.db().collection('quest_conversion_score_states').findOne(
              {
                quest_id: row.quest_id,
                conversion_id: row.conversion_id,
                projection_version: row.projection_version,
              },
              { session },
            )
          : Promise.resolve(null),
        mustCheckProjection
          ? this.db().collection('quest_user_score_projections').findOne(
              {
                quest_id: row.quest_id,
                user_id: row.user_id,
                projection_version: row.projection_version,
              },
              { session },
            )
          : Promise.resolve(null),
      ]);
      if (
        (mustCheckState &&
          (!state || questScoreChecksum(state) !== row.postimage_state_hash)) ||
        (!mustCheckState &&
          row.kind === 'conversion' &&
          newerStatePreimages.get(conversionKey) !==
            row.postimage_state_hash) ||
        (mustCheckProjection &&
          (!projection ||
            questScoreChecksum(projection) !==
              row.postimage_projection_hash)) ||
        (!mustCheckProjection &&
          newerProjectionPreimages.get(userKey) !==
            row.postimage_projection_hash)
      ) {
        drift += 1;
      }
      if (row.kind === 'conversion') {
        newerStatePreimages.set(conversionKey, row.preimage_state_hash);
      }
      newerProjectionPreimages.set(userKey, row.preimage_projection_hash);
    }
    return drift;
  }

  private async restoreJournalRow(
    row: OperatorPreimage,
    artifact: QuestScoreOperatorApplyArtifact,
    plan: QuestScoreOperationPlan,
    session: MongoClientSession,
  ): Promise<void> {
    assertQuestScoreJournalPreimagesIntact(row);
    const db = this.db();
    if (row.kind === 'projection_only') {
      await restoreDocument(
        db,
        'quest_user_score_projections',
        {
          quest_id: row.quest_id,
          user_id: row.user_id,
          projection_version: row.projection_version,
        },
        row.preimage_projection,
        session,
      );
      await db.collection(OPERATOR_ROLLBACK_COLLECTION).insertOne(
        buildProjectionOnlyCompensation({
          rollbackRunId: plan.run_id,
          sourceRunId: artifact.run_id,
          sourceJournalId: row._id,
          preimageProjection: row.preimage_projection,
          createdAt: new Date(),
        }),
        { session },
      );
      return;
    }
    const sourceEvent = await db
      .collection('quest_conversion_score_events')
      .findOne({ event_key: row.source_event_key }, { session });
    if (
      !sourceEvent ||
      !row.source_event_hash ||
      questScoreChecksum(sourceEvent) !== row.source_event_hash
    ) {
      throw new Error('Quest score source event drifted before rollback.');
    }
    await restoreDocument(
      db,
      'quest_conversion_score_states',
      {
        quest_id: row.quest_id,
        conversion_id: row.conversion_id,
        projection_version: row.projection_version,
      },
      row.preimage_state,
      session,
    );
    await restoreDocument(
      db,
      'quest_user_score_projections',
      {
        quest_id: row.quest_id,
        user_id: row.user_id,
        projection_version: row.projection_version,
      },
      row.preimage_projection,
      session,
    );

    const compensationKey = stableScorePayloadHash({
      rollback_run_id: plan.run_id,
      source_run_id: artifact.run_id,
      source_event_key: row.source_event_key,
    });
    const restoredState = row.preimage_state;
    const now = new Date();
    const compensation = {
      ...withoutMongoIdentity(sourceEvent),
      event_key: compensationKey,
      status: String(restoredState?.status ?? 'rolled_back'),
      classification: String(
        restoredState?.classification ?? 'operator_rollback',
      ),
      reason: `operator_compensation:${artifact.run_id}`,
      frozen_score: Number(restoredState?.frozen_score ?? 0),
      delta: -Number(sourceEvent.delta ?? 0),
      epoch: Number(restoredState?.epoch ?? sourceEvent.epoch ?? 0),
      fx_currency: String(
        restoredState?.fx_currency ?? sourceEvent.fx_currency,
      ),
      fx_rate_to_thb: Number(
        restoredState?.fx_rate_to_thb ?? sourceEvent.fx_rate_to_thb ?? 0,
      ),
      fx_source: String(restoredState?.fx_source ?? sourceEvent.fx_source),
      fx_as_of: restoredState?.fx_as_of ?? sourceEvent.fx_as_of,
      source_payload_hash: String(sourceEvent.source_payload_hash),
      observed_at: now,
      event_kind: 'operator_compensation',
      operation_run_id: plan.run_id,
      source_operation_run_id: artifact.run_id,
      compensates_event_key: row.source_event_key,
      createdAt: now,
      updatedAt: now,
    };
    await db
      .collection('quest_conversion_score_events')
      .insertOne(compensation, { session });
    await db.collection(OPERATOR_ROLLBACK_COLLECTION).insertOne(
      {
        rollback_run_id: plan.run_id,
        source_run_id: artifact.run_id,
        source_journal_id: row._id,
        compensation_event_key: compensationKey,
        restored_state_hash: questScoreChecksum(row.preimage_state),
        restored_projection_hash: questScoreChecksum(row.preimage_projection),
        created_at: now,
      },
      { session },
    );
  }

  private async projectionEvidence(
    session?: MongoClientSession,
  ): Promise<ReturnType<typeof canonicalQuestScoreProjectionEvidence>> {
    const aggregate = this.projectionModel.aggregate<{
      user_id: Types.ObjectId;
      conversion_points: number;
      merchant_bonus_points: number;
      threshold_bonus_points: number;
      referral_points: number;
      social_points: number;
      score: number;
      source_high_water: string;
    }>([
      {
        $match: {
          quest_id: new Types.ObjectId(CURRENT_QUEST_SCORE_SCOPE.quest_id),
          projection_version: QUEST_SCORE_POLICY_VERSION,
          score: { $gt: 0 },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: '_operator_user',
        },
      },
      { $match: { '_operator_user.0': { $exists: true } } },
      { $sort: { score: -1, user_id: 1 } },
      { $unset: '_operator_user' },
    ]);
    if (session) {
      aggregate.session(session as unknown as MongooseClientSession);
    }
    const rows = await aggregate;
    return canonicalQuestScoreProjectionEvidence(rows);
  }

  private async currentEventStateCounts(session?: MongoClientSession): Promise<{
    events: number;
    states: number;
  }> {
    const filter = {
      quest_id: new Types.ObjectId(CURRENT_QUEST_SCORE_SCOPE.quest_id),
      projection_version: QUEST_SCORE_POLICY_VERSION,
    };
    const [events, states] = await Promise.all([
      this.db()
        .collection('quest_conversion_score_events')
        .countDocuments(filter, { session }),
      this.db()
        .collection('quest_conversion_score_states')
        .countDocuments(filter, { session }),
    ]);
    return { events, states };
  }

  private async moneyBoundaryHash(
    candidates: RuntimeCandidate[],
    session?: MongoClientSession,
    additionalUsers: Types.ObjectId[] = [],
  ): Promise<string> {
    return this.moneyBoundaryHashForIds(
      candidates.map((candidate) => candidate.conversion._id),
      candidates
        .map((candidate) => candidate.conversion.user_id)
        .filter((value): value is Types.ObjectId => Boolean(value))
        .concat(additionalUsers),
      session,
    );
  }

  private async missingLegacyProjectionUsers(
    quest: QuestScoreQuestSnapshot,
    session?: MongoClientSession,
  ): Promise<Types.ObjectId[]> {
    const config = quest.provisional_scoring;
    if (!config) return [];
    const pointRows = await this.db()
      .collection<QuestPointSourceRow>('points')
      .find(
        {
          type: 'add',
          user_id: { $type: 'objectId' },
          $or: [
            {
              action: 'referral',
              createdAt: {
                $gte: new Date(config.window_start_at),
                $lt: new Date(config.window_end_exclusive_at),
              },
            },
            {
              action: { $regex: '^reward_quest_social' },
              updatedAt: {
                $gte: new Date(config.window_start_at),
                $lt: new Date(config.window_end_exclusive_at),
              },
            },
          ],
        },
        {
          projection: {
            _id: 1,
            user_id: 1,
            point: 1,
            type: 1,
            action: 1,
            createdAt: 1,
            updatedAt: 1,
            idempotency_key: 1,
          },
          session,
        },
      )
      .sort({ user_id: 1, _id: 1 })
      .toArray();
    const byUser = new Map<
      string,
      {
        userId: Types.ObjectId;
        referral: QuestPointSourceRow[];
        social: QuestPointSourceRow[];
      }
    >();
    for (const row of pointRows) {
      if (!Types.ObjectId.isValid(String(row.user_id ?? ''))) continue;
      const userKey = String(row.user_id);
      const group = byUser.get(userKey) ?? {
        userId: new Types.ObjectId(userKey),
        referral: [],
        social: [],
      };
      if (String(row.action) === 'referral') group.referral.push(row);
      else group.social.push(row);
      byUser.set(userKey, group);
    }
    if (byUser.size === 0) return [];
    const userIds = [...byUser.values()].map((row) => row.userId);
    const [users, projections] = await Promise.all([
      this.db()
        .collection('users')
        .find({ _id: { $in: userIds } }, { projection: { _id: 1 }, session })
        .toArray(),
      this.db()
        .collection<QuestPointProjectionSnapshot & { user_id: unknown }>(
          'quest_user_score_projections',
        )
        .find(
          {
            quest_id: new Types.ObjectId(String(quest._id)),
            projection_version: QUEST_SCORE_POLICY_VERSION,
            user_id: { $in: userIds },
          },
          {
            projection: {
              user_id: 1,
              referral_points: 1,
              social_points: 1,
              point_source_high_water: 1,
            },
            session,
          },
        )
        .toArray(),
    ]);
    const validUsers = new Set(users.map((row) => String(row._id)));
    const projectionsByUser = new Map(
      projections.map((row) => [String(row.user_id), row]),
    );
    return [...byUser.values()]
      .filter((group) => validUsers.has(String(group.userId)))
      .filter((group) => {
        const summary = summarizeQuestPointSources(
          group.referral,
          group.social,
        );
        const projection = projectionsByUser.get(String(group.userId));
        return questPointProjectionNeedsRefresh(projection, summary);
      })
      .map((group) => group.userId)
      .sort((left, right) => String(left).localeCompare(String(right)));
  }

  private async moneyBoundaryHashForSourceRun(
    sourceRunId: string,
    rows: OperatorPreimage[],
    session?: MongoClientSession,
  ): Promise<string> {
    const cursor = await this.db()
      .collection(OPERATOR_CURSOR_COLLECTION)
      .findOne({ run_id: sourceRunId }, { session });
    if (cursor) {
      return this.moneyBoundaryHashForIds(
        ((cursor.money_scope_conversion_ids as Types.ObjectId[]) ?? []).map(
          (value) => new Types.ObjectId(String(value)),
        ),
        ((cursor.money_scope_user_ids as Types.ObjectId[]) ?? []).map(
          (value) => new Types.ObjectId(String(value)),
        ),
        session,
      );
    }
    return this.moneyBoundaryHashForIds(
      rows
        .map((row) => row.conversion_id)
        .filter((value): value is Types.ObjectId => Boolean(value)),
      rows.map((row) => row.user_id),
      session,
    );
  }

  private async moneyBoundaryHashForIds(
    conversionIds: Types.ObjectId[],
    userIds: Types.ObjectId[],
    session?: MongoClientSession,
  ): Promise<string> {
    const db = this.db();
    const uniqueUsers = uniqueObjectIds(userIds);
    const uniqueConversions = uniqueObjectIds(conversionIds);
    const users = await db
      .collection('users')
      .find(
        { _id: { $in: uniqueUsers } },
        {
          session,
          projection: {
            _id: 1,
            wallet_frozen: 1,
            wallet_frozen_at: 1,
            withdraw_lock_seq: 1,
            mycashback_linked_ids: 1,
          },
        },
      )
      .sort({ _id: 1 })
      .toArray();
    const linkedCashbackIds = uniqueObjectIds(
      users.flatMap((user) =>
        Array.isArray(user.mycashback_linked_ids)
          ? (user.mycashback_linked_ids as Types.ObjectId[])
          : [],
      ),
    );
    const [conversions, points, withdrawals, cashbacks] = await Promise.all([
      db
        .collection('conversions')
        .find(
          { _id: { $in: uniqueConversions } },
          {
            session,
            projection: {
              _id: 1,
              user_id: 1,
              conversion_id: 1,
              conversion_status: 1,
              currency: 1,
              sale_amount: 1,
              payout: 1,
              add_point: 1,
              legacy_point_amount: 1,
              legacy_point_reconciliation_status: 1,
              legacy_point_payout_key: 1,
              legacy_point_reversal_key: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
      db
        .collection('points')
        .find(
          { user_id: { $in: uniqueUsers } },
          {
            session,
            projection: {
              _id: 1,
              user_id: 1,
              conversion_id: 1,
              point: 1,
              type: 1,
              action: 1,
              idempotency_key: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
      db
        .collection('withdraws')
        .find(
          { user_id: { $in: uniqueUsers } },
          {
            session,
            projection: {
              _id: 1,
              user_id: 1,
              amount_total: 1,
              amount_net: 1,
              status: 1,
              currency: 1,
              conversion_id: 1,
              mycashback_id: 1,
              mycashback_voided_at: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
      db
        .collection('usermycashbacks')
        .find(
          { _id: { $in: linkedCashbackIds } },
          {
            session,
            projection: {
              _id: 1,
              balance: 1,
              binded: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
    ]);
    return questScoreChecksum({
      users,
      conversions,
      points,
      withdrawals,
      cashbacks,
    });
  }
}

@Module({})
class QuestProvisionalScoreOperatorModule {}

export const QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS = [
  { name: Quest.name, schema: QuestSchema },
  { name: Conversion.name, schema: ConversionSchema },
  { name: Point.name, schema: PointSchema },
  { name: Offer.name, schema: OfferSchema },
  { name: User.name, schema: UserSchema },
  {
    name: QuestConversionScoreEvent.name,
    schema: QuestConversionScoreEventSchema,
  },
  {
    name: QuestConversionScoreState.name,
    schema: QuestConversionScoreStateSchema,
  },
  {
    name: QuestUserScoreProjection.name,
    schema: QuestUserScoreProjectionSchema,
  },
  {
    name: QuestProvisionalScoreJob.name,
    schema: QuestProvisionalScoreJobSchema,
  },
  {
    name: QuestProvisionalScoreLease.name,
    schema: QuestProvisionalScoreLeaseSchema,
  },
];

// The score service's ports, as QuestProvisionalScoreModule provides them
// (#6929 review H1). The service needs the engine and the transaction port to
// boot; without them this context built it from shifted positional arguments.
const QUEST_PROVISIONAL_SCORE_OPERATOR_PROVIDERS: Provider[] = [
  DefaultQuestFxRateProvider,
  {
    provide: QUEST_FX_RATE_PROVIDER,
    useExisting: DefaultQuestFxRateProvider,
  },
  LEASE_PORT_PROVIDER,
  TRANSACTION_PORT_PROVIDER,
  QUEST_PROVISIONAL_SCORE_ENGINE_PROVIDER,
  // The coordinator's queue port (#6403 Part 5): it needs it to boot.
  QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
  QuestProvisionalScoreCoordinator,
  QuestProvisionalScoreService,
  QuestProvisionalScoreOperatorRuntime,
];

export function operatorModule(uri: string): DynamicModule {
  return {
    module: QuestProvisionalScoreOperatorModule,
    imports: [
      UserDataModule,
      MongooseModule.forRoot(uri, {
        autoCreate: false,
        autoIndex: false,
      }),
      MongooseModule.forFeature(QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS),
    ],
    providers: QUEST_PROVISIONAL_SCORE_OPERATOR_PROVIDERS,
    exports: [QuestProvisionalScoreOperatorRuntime],
  };
}

export async function createQuestScoreOperatorRuntimeContext(
  uri: string,
): Promise<QuestScoreOperatorRuntimeContext> {
  const app = await NestFactory.createApplicationContext(operatorModule(uri), {
    logger: false,
  });
  const runtime = app.get(QuestProvisionalScoreOperatorRuntime);
  const connection = app.get<Connection>(getConnectionToken());
  const db = runtime.db();
  return {
    runtime,
    db,
    startSession: () =>
      connection.startSession() as unknown as Promise<MongoClientSession>,
    close: () => app.close(),
  };
}

async function restoreDocument(
  db: Db,
  collectionName: string,
  filter: Record<string, unknown>,
  preimage: MongoDocument | null,
  session: MongoClientSession,
): Promise<void> {
  if (preimage) {
    const result = await db
      .collection(collectionName)
      .replaceOne(filter, preimage, { session, upsert: false });
    if (result.matchedCount !== 1) {
      throw new Error(`Quest score ${collectionName} restore CAS was lost.`);
    }
    return;
  }
  const result = await db
    .collection(collectionName)
    .deleteOne(filter, { session });
  if (result.deletedCount !== 1) {
    throw new Error(`Quest score ${collectionName} delete CAS was lost.`);
  }
}

function compareCandidate<T extends Pick<RuntimeCandidate, 'conversion'>>(
  left: T,
  right: T,
): number {
  const time =
    new Date(left.conversion.datetime_conversion).getTime() -
    new Date(right.conversion.datetime_conversion).getTime();
  return (
    time ||
    String(left.conversion._id).localeCompare(String(right.conversion._id))
  );
}

function isAfterWatermark(
  conversion: { _id: unknown; datetime_conversion: Date },
  createdAt: Date,
  id: Types.ObjectId,
): boolean {
  const conversionAt = new Date(conversion.datetime_conversion);
  return (
    conversionAt > createdAt ||
    (conversionAt.getTime() === createdAt.getTime() &&
      String(conversion._id) > String(id))
  );
}

function uniqueObjectIds(values: Types.ObjectId[]): Types.ObjectId[] {
  return [...new Map(values.map((value) => [String(value), value])).values()];
}

function withoutMongoIdentity(value: MongoDocument): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key]) => !['_id', 'createdAt', 'updatedAt', '__v'].includes(key),
    ),
  );
}

function hashIdentity(value: unknown): string {
  return questScoreChecksum({ id: String(value ?? '') });
}

function safeCode(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_:-]+/g, '_')
    .slice(0, 160);
}
