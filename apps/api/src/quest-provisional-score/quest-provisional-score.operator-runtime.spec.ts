import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { QUEST_FX_RATE_PROVIDER } from 'src/quest-task-engine/quest-fx-rate.provider';
import {
  CURRENT_QUEST_SCORE_SCOPE,
  questScoreChecksum,
} from 'src/tasks/quest-conversion-score-operator';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import { canonicalQuestScoreProjectionEvidence } from './quest-provisional-score.evidence';
import { MongoQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.mongo.adapter';
import { QuestProvisionalScoreOperatorPort } from './quest-provisional-score.operator.port';
import {
  QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS,
  operatorModule,
  assertUniqueAuthoritativeReconciliationCycle,
  assertQuestScoreReconciliationEvidenceCurrent,
  assertQuestScoreReconciliationLeaseCurrent,
  assertQuestScoreJournalEvidence,
  assertQuestScoreJournalPreimagesIntact,
  buildProjectionOnlyCompensation,
  buildProjectionOnlyPreimageJournal,
  buildAppliedQuestScoreInspection,
  buildQuestScoreLegacyCanarySeed,
  questScoreDurableConversionObservedAt,
  questScoreJournalEvidence,
  questScoreOperationalEvidenceHash,
  questScoreReconciliationManifestHashes,
  QuestProvisionalScoreOperatorRuntime,
  questScoreResumeSourceCandidates,
  resolveQuestScoreSourceCursorProgress,
  selectQuestScoreCanary,
  selectQuestScoreResumableBatch,
} from './quest-provisional-score.operator-runtime';
import {
  QuestProvisionalScoreService,
  questScoreScoringConfigHash,
  questScoreTransitionEventKey,
  resolveQuestScoreTransitionEventKey,
} from './quest-provisional-score.service';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import { QuestConversionScoreEvent } from './schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';

const BASE_TIME = new Date('2026-07-01T00:00:00.000Z');

/**
 * A model stub whose every read answers with its model's name, so an engine
 * call that reaches another model, or none, shows in the answer.
 */
function namedModel(name: string) {
  const query = (value: unknown) => ({
    select: () => query(value),
    sort: () => query(value),
    limit: () => query(value),
    lean: () => Promise.resolve(value),
    then: (
      resolve: (value: unknown) => unknown,
      reject?: (error: unknown) => unknown,
    ) => Promise.resolve(value).then(resolve, reject),
  });
  return {
    find: () => query([name]),
    findById: () => query({ model: name }),
    findOne: () => query({ model: name }),
    findOneAndUpdate: async () => ({ model: name }),
    updateOne: async () => ({ matchedCount: 1 }),
    create: async (docs: unknown[]) => docs,
    collection: { countDocuments: async () => 0 },
  };
}

/** A port read's answer, or the reason it refused, as a value. */
function answerOf(read: () => Promise<unknown>): Promise<unknown> {
  return Promise.resolve()
    .then(read)
    .catch((error: Error) => `refused: ${error.message}`);
}

function candidate(
  id: string,
  normalizedStatus: string,
  state?: { exists: boolean; active: boolean },
) {
  return {
    conversion: {
      _id: new Types.ObjectId(id),
      conversion_id: Number(id.slice(-6)),
      conversion_status: normalizedStatus,
      datetime_conversion: BASE_TIME,
    },
    normalizedStatus,
    hasCurrentScoreState: state?.exists,
    currentScoreActive: state?.active,
  };
}

describe('Quest provisional-score operator runtime', () => {
  it('selects the exact five approved canary classes deterministically', () => {
    const rows = [
      candidate('000000000000000000000009', 'paid'),
      candidate('000000000000000000000005', 'yet_to_consume'),
      candidate('000000000000000000000004', 'rejected', {
        exists: true,
        active: true,
      }),
      candidate('000000000000000000000003', 'approved'),
      candidate('000000000000000000000002', 'pending'),
      candidate('000000000000000000000001', 'pending', {
        exists: true,
        active: true,
      }),
    ];

    expect(
      selectQuestScoreCanary([...rows].reverse()).map((row) =>
        String(row.conversion._id),
      ),
    ).toEqual([
      '000000000000000000000001',
      '000000000000000000000002',
      '000000000000000000000003',
      '000000000000000000000004',
      '000000000000000000000005',
    ]);
  });

  it('fails closed instead of substituting a missing canary class', () => {
    expect(() =>
      selectQuestScoreCanary([
        candidate('000000000000000000000001', 'pending', {
          exists: true,
          active: true,
        }),
        candidate('000000000000000000000002', 'pending'),
        candidate('000000000000000000000003', 'approved'),
        candidate('000000000000000000000004', 'rejected', {
          exists: true,
          active: true,
        }),
        candidate('000000000000000000000005', 'paid'),
      ]),
    ).toThrow(/yet-to-consume/i);
  });

  it('selects all five canary classes on a fresh shadow from legacy point evidence', () => {
    const existingPending = {
      ...candidate('000000000000000000000011', 'pending'),
      hasLegacyPurchasePoint: true,
    };
    const missingPending = candidate('000000000000000000000012', 'pending');
    const approved = candidate('000000000000000000000013', 'approved');
    const rejectedStale = {
      ...candidate('000000000000000000000014', 'rejected'),
      hasLegacyPurchasePoint: true,
    };
    const yetToConsume = candidate(
      '000000000000000000000015',
      'yet_to_consume',
    );

    const selected = selectQuestScoreCanary(
      [
        yetToConsume,
        rejectedStale,
        approved,
        missingPending,
        existingPending,
      ].reverse(),
    );

    expect(selected.map((row) => String(row.conversion._id))).toEqual([
      '000000000000000000000011',
      '000000000000000000000012',
      '000000000000000000000013',
      '000000000000000000000014',
      '000000000000000000000015',
    ]);
    expect(selected.every((row) => row.hasCurrentScoreState !== true)).toBe(
      true,
    );
  });

  it('derives prior-active canary evidence from legacy points and quarantines ambiguous attribution', async () => {
    const pendingUser = new Types.ObjectId('000000000000000000000021');
    const rejectedUser = new Types.ObjectId('000000000000000000000022');
    const conflictingUser = new Types.ObjectId('000000000000000000000023');
    const pending = {
      ...candidate('000000000000000000000101', 'pending'),
      conversion: {
        ...candidate('000000000000000000000101', 'pending').conversion,
        user_id: pendingUser,
      },
    };
    const ambiguous = {
      ...candidate('000000000000000000000102', 'rejected'),
      conversion: {
        ...candidate('000000000000000000000102', 'rejected').conversion,
        user_id: rejectedUser,
      },
    };
    const conflicting = {
      ...candidate('000000000000000000000103', 'rejected'),
      conversion: {
        ...candidate('000000000000000000000103', 'rejected').conversion,
        user_id: conflictingUser,
      },
    };
    const duplicateIdentity = {
      ...candidate('000000000000000000000104', 'pending'),
      conversion: {
        ...candidate('000000000000000000000104', 'pending').conversion,
        user_id: pendingUser,
      },
    };
    const duplicateIdentityPeer = {
      ...candidate('000000000000000000000105', 'pending'),
      conversion: {
        ...candidate('000000000000000000000105', 'pending').conversion,
        conversion_id: duplicateIdentity.conversion.conversion_id,
        user_id: pendingUser,
      },
    };
    const points = [
      {
        _id: new Types.ObjectId('000000000000000000000030'),
        conversion_id: pending.conversion.conversion_id,
        user_id: pendingUser,
        point: 25,
      },
      {
        _id: new Types.ObjectId('000000000000000000000031'),
        conversion_id: ambiguous.conversion.conversion_id,
        user_id: rejectedUser,
        point: 30,
      },
      {
        _id: new Types.ObjectId('000000000000000000000032'),
        conversion_id: ambiguous.conversion.conversion_id,
        user_id: rejectedUser,
        point: 30,
      },
      {
        _id: new Types.ObjectId('000000000000000000000033'),
        conversion_id: conflicting.conversion.conversion_id,
        user_id: pendingUser,
        point: 35,
      },
    ];
    const toArray = jest.fn(async () => points);
    const sort = jest.fn(() => ({ toArray }));
    const find = jest.fn(() => ({ sort }));
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      db: () => ({
        collection: () => ({ find }),
      }),
    });

    await (
      runtime as unknown as {
        annotateLegacyPurchasePointEvidence(
          candidates: unknown[],
        ): Promise<void>;
      }
    ).annotateLegacyPurchasePointEvidence([
      pending,
      ambiguous,
      conflicting,
      duplicateIdentity,
      duplicateIdentityPeer,
    ]);

    expect(find).toHaveBeenCalledWith(
      {
        conversion_id: {
          $in: [
            pending.conversion.conversion_id,
            ambiguous.conversion.conversion_id,
            conflicting.conversion.conversion_id,
          ],
        },
        action: 'purchase',
        type: 'add',
      },
      expect.any(Object),
    );
    expect(pending).toMatchObject({
      hasLegacyPurchasePoint: true,
      legacyPurchasePointId: points[0]._id,
      legacyPurchaseScore: 25,
    });
    expect(pending).not.toHaveProperty('quarantineCode');
    expect(duplicateIdentity).toMatchObject({
      quarantineCode: 'ambiguous_legacy_conversion_identity',
    });
    expect(duplicateIdentityPeer).toMatchObject({
      quarantineCode: 'ambiguous_legacy_conversion_identity',
    });
    expect(ambiguous).toMatchObject({
      quarantineCode: 'ambiguous_legacy_purchase_points',
    });
    expect(conflicting).toMatchObject({
      quarantineCode: 'conflicting_legacy_point_attribution',
    });
  });

  it('recovers pre-grace rows from durable updatedAt and fails closed at the grace boundary', async () => {
    const conversionAt = new Date('2026-07-01T00:00:00.000Z');
    const beforeGrace = new Date('2026-08-07T16:59:59.999Z');
    const atGrace = new Date('2026-08-07T17:00:00.000Z');
    expect(
      questScoreDurableConversionObservedAt(beforeGrace, conversionAt),
    ).toEqual(beforeGrace);
    expect(
      questScoreDurableConversionObservedAt(
        new Date(conversionAt.getTime() - 1),
        conversionAt,
      ),
    ).toBeNull();
    expect(
      questScoreDurableConversionObservedAt(
        beforeGrace.toISOString(),
        conversionAt,
      ),
    ).toBeNull();

    const userId = new Types.ObjectId('000000000000000000000041');
    const rows = [
      {
        _id: new Types.ObjectId('000000000000000000000042'),
        conversion_id: 42,
        conversion_status: 'pending',
        datetime_conversion: conversionAt,
        updatedAt: beforeGrace,
        user_id: userId,
        sale_amount: 100,
        payout: 1,
      },
      {
        _id: new Types.ObjectId('000000000000000000000043'),
        conversion_id: 43,
        conversion_status: 'pending',
        datetime_conversion: conversionAt,
        updatedAt: atGrace,
        user_id: userId,
        sale_amount: 100,
        payout: 1,
      },
      {
        _id: new Types.ObjectId('000000000000000000000044'),
        conversion_id: 44,
        conversion_status: 'pending',
        datetime_conversion: conversionAt,
        updatedAt: 'invalid',
        user_id: userId,
        sale_amount: 100,
        payout: 1,
      },
      {
        // A stored array holding an in-window date matches the store's range
        // and arrives raw; it has no single observed time.
        _id: new Types.ObjectId('000000000000000000000045'),
        conversion_id: 45,
        conversion_status: 'pending',
        datetime_conversion: [conversionAt],
        updatedAt: beforeGrace,
        user_id: userId,
        sale_amount: 100,
        payout: 1,
      },
    ];
    const readWindowConversions = jest.fn(async () => rows);
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      evidence: { readWindowConversions },
      coordinator: {
        sourcePayloadHash: jest.fn(
          (conversion: { _id: Types.ObjectId }) =>
            `hash-${String(conversion._id)}`,
        ),
      },
    });

    const loaded = await (
      runtime as unknown as {
        loadInWindowCandidates(quest: Record<string, unknown>): Promise<
          Array<{
            observedAt?: Date;
            classification: string;
            quarantineCode?: string;
          }>
        >;
      }
    ).loadInWindowCandidates({
      provisional_scoring: {
        window_start_at: '2026-06-30T17:00:00.000Z',
        window_end_exclusive_at: '2026-07-31T17:00:00.000Z',
        arrival_grace_end_at: '2026-08-07T17:00:00.000Z',
      },
    });

    expect(loaded[0]).toMatchObject({
      observedAt: beforeGrace,
      classification: 'eligible',
    });
    expect(loaded[1]).toMatchObject({
      observedAt: atGrace,
      classification: 'after_grace',
    });
    expect(loaded[2]).toMatchObject({
      classification: 'quarantined',
      quarantineCode: 'invalid_conversion_observed_at',
    });
    expect(loaded[2]).not.toHaveProperty('observedAt');
    expect(loaded[3]).toMatchObject({
      classification: 'quarantined',
      quarantineCode: 'invalid_conversion_observed_at',
    });
    expect(loaded[3]).not.toHaveProperty('observedAt');
    expect(readWindowConversions).toHaveBeenCalledWith(
      {
        start: new Date(CURRENT_QUEST_SCORE_SCOPE.window_start_at),
        endExclusive: new Date(
          CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
        ),
      },
      undefined,
    );

    // The window scan reads inside the caller's transaction when it has one.
    const session = { transaction: { isActive: true } };
    await (
      runtime as unknown as {
        loadInWindowCandidates(
          quest: Record<string, unknown>,
          session: unknown,
        ): Promise<unknown[]>;
      }
    ).loadInWindowCandidates(
      {
        provisional_scoring: {
          window_start_at: '2026-06-30T17:00:00.000Z',
          window_end_exclusive_at: '2026-07-31T17:00:00.000Z',
          arrival_grace_end_at: '2026-08-07T17:00:00.000Z',
        },
      },
      session,
    );
    const calls = readWindowConversions.mock.calls as unknown as unknown[][];
    const token = calls[calls.length - 1][1] as Parameters<
      typeof mongoSessionOf
    >[0];
    expect(mongoSessionOf(token)).toBe(session);
  });

  it('builds and applies an auditable legacy seed, exact rejection removal, and idempotent replay', async () => {
    const legacyPointId = new Types.ObjectId('000000000000000000000051');
    const observedAt = new Date('2026-07-10T00:00:00.000Z');
    const prepared = {
      outcome: 'apply' as const,
      quest_id: new Types.ObjectId('000000000000000000000052'),
      conversion_id: new Types.ObjectId('000000000000000000000053'),
      user_id: new Types.ObjectId('000000000000000000000054'),
      projection_version: 1,
      quest_config_hash: 'a'.repeat(64),
      source_payload_hash: 'b'.repeat(64),
      score_input_hash: 'c'.repeat(64),
      score_conversion_at: BASE_TIME,
      canonical_provider_identity: 'involve:test:53',
      observed_at: observedAt,
      status: 'rejected',
      classification: 'terminal',
      reason: 'terminal_status',
      score_active: false,
      score: 0,
      merchant_id: 53,
      fx: {
        currency: 'THB',
        rate: 0,
        source: 'not_scored',
        as_of: BASE_TIME,
      },
      source_authoritative: true,
    };
    const seed = buildQuestScoreLegacyCanarySeed({
      planRunId: 'canary-compound-1',
      legacyPointId,
      legacyScore: 25,
      observedAt,
      prepared,
    });
    expect(seed.sourcePayloadHash).not.toBe(prepared.source_payload_hash);
    expect(seed.event).toMatchObject({
      event_key: seed.eventKey,
      event_kind: 'operator_canary_seed',
      status: 'pending',
      classification: 'eligible',
      frozen_score: 25,
      delta: 25,
      source_payload_hash: seed.sourcePayloadHash,
    });
    expect(seed.state).toMatchObject({
      score_active: true,
      frozen_score: 25,
      source_payload_hash: seed.sourcePayloadHash,
    });

    const seedLegacyCanaryActiveStateWithJournal = jest.fn(async () => {});
    const applyPreparedWithJournal = jest.fn(async () => ({
      outcome: 'applied' as const,
      delta: -25,
      projection_score: 0,
    }));
    const applyPreparedInSession = jest.fn(async () => ({
      outcome: 'duplicate' as const,
      delta: 0,
      projection_score: 0,
    }));
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      seedLegacyCanaryActiveStateWithJournal,
      applyPreparedWithJournal,
      scoreService: { applyPreparedInSession },
    });
    const candidateRow = {
      ...candidate('000000000000000000000053', 'rejected'),
      observedAt,
      hasLegacyPurchasePoint: true,
      legacyPurchasePointId: legacyPointId,
      legacyPurchaseScore: 25,
    };
    const plan = {
      action: 'canary',
      run_id: 'canary-compound-1',
    };
    const session = {};

    await expect(
      (
        runtime as unknown as {
          applyCanaryCandidateWithJournal(
            candidateValue: unknown,
            preparedValue: unknown,
            planValue: unknown,
            sequence: number,
            moneyBoundaryHash: string,
            sessionValue: unknown,
          ): Promise<number>;
        }
      ).applyCanaryCandidateWithJournal(
        candidateRow,
        prepared,
        plan,
        3,
        'd'.repeat(64),
        session,
      ),
    ).resolves.toBe(2);
    expect(seedLegacyCanaryActiveStateWithJournal).toHaveBeenCalledWith(
      candidateRow,
      prepared,
      plan,
      3,
      'd'.repeat(64),
      session,
    );
    expect(applyPreparedWithJournal).toHaveBeenCalledWith(
      prepared,
      plan,
      4,
      'd'.repeat(64),
      session,
    );
    expect(applyPreparedInSession).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the rejected-stale canary does not remove the exact legacy score', async () => {
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      seedLegacyCanaryActiveStateWithJournal: jest.fn(async () => {}),
      applyPreparedWithJournal: jest.fn(async () => ({
        outcome: 'applied',
        delta: -24,
        projection_score: 0,
      })),
      scoreService: {
        applyPreparedInSession: jest.fn(),
      },
    });
    const prepared = {
      outcome: 'apply',
      score_active: false,
    };

    await expect(
      (
        runtime as unknown as {
          applyCanaryCandidateWithJournal(
            candidateValue: unknown,
            preparedValue: unknown,
            planValue: unknown,
            sequence: number,
            moneyBoundaryHash: string,
            sessionValue: unknown,
          ): Promise<number>;
        }
      ).applyCanaryCandidateWithJournal(
        {
          ...candidate('000000000000000000000055', 'rejected'),
          observedAt: BASE_TIME,
          hasLegacyPurchasePoint: true,
          legacyPurchasePointId: new Types.ObjectId('000000000000000000000056'),
          legacyPurchaseScore: 25,
        },
        prepared,
        { action: 'canary' },
        0,
        'e'.repeat(64),
        {},
      ),
    ).rejects.toThrow(/exact negative transition/i);
  });

  it('checks only the latest compound canary postimage before reverse-order rollback', async () => {
    const questId = new Types.ObjectId('000000000000000000000060');
    const conversionId = new Types.ObjectId('000000000000000000000061');
    const userId = new Types.ObjectId('000000000000000000000062');
    const currentState = {
      _id: new Types.ObjectId('000000000000000000000063'),
      score_active: false,
      frozen_score: 25,
    };
    const currentProjection = {
      _id: new Types.ObjectId('000000000000000000000064'),
      score: 0,
    };
    const seedState = {
      _id: currentState._id,
      score_active: true,
      frozen_score: 25,
    };
    const seedProjection = {
      _id: currentProjection._id,
      score: 25,
    };
    const rows = [
      {
        sequence: 1,
        kind: 'conversion',
        quest_id: questId,
        projection_version: 1,
        conversion_id: conversionId,
        user_id: userId,
        preimage_state_hash: questScoreChecksum(seedState),
        preimage_projection_hash: questScoreChecksum(seedProjection),
        postimage_state_hash: questScoreChecksum(currentState),
        postimage_projection_hash: questScoreChecksum(currentProjection),
      },
      {
        sequence: 0,
        kind: 'conversion',
        quest_id: questId,
        projection_version: 1,
        conversion_id: conversionId,
        user_id: userId,
        preimage_state_hash: questScoreChecksum(null),
        preimage_projection_hash: questScoreChecksum(null),
        postimage_state_hash: questScoreChecksum(seedState),
        postimage_projection_hash: questScoreChecksum(seedProjection),
      },
    ];
    const stateFindOne = jest.fn(async () => currentState);
    const projectionFindOne = jest.fn(async () => currentProjection);
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      db: () => ({
        collection: (name: string) => ({
          findOne:
            name === 'quest_conversion_score_states'
              ? stateFindOne
              : projectionFindOne,
        }),
      }),
    });

    await expect(
      (
        runtime as unknown as {
          rollbackDrift(journalRows: unknown[]): Promise<number>;
        }
      ).rollbackDrift(rows),
    ).resolves.toBe(0);
    expect(stateFindOne).toHaveBeenCalledTimes(1);
    await expect(
      (
        runtime as unknown as {
          rollbackDrift(journalRows: unknown[]): Promise<number>;
        }
      ).rollbackDrift([
        { ...rows[0], preimage_state_hash: 'f'.repeat(64) },
        rows[1],
      ]),
    ).resolves.toBe(1);
  });

  it('journals and compensates projection-only rebuilds without a fake conversion event', () => {
    const questId = new Types.ObjectId('000000000000000000000101');
    const userId = new Types.ObjectId('000000000000000000000102');
    const journalId = new Types.ObjectId('000000000000000000000103');
    const createdAt = new Date('2026-07-02T00:00:00.000Z');
    const preimageProjection = { score: 7 };
    const postimageProjection = { score: 11 };

    const journal = buildProjectionOnlyPreimageJournal({
      sourceRunId: 'backfill-run-1',
      sequence: 4,
      questId,
      userId,
      preimageProjection,
      postimageProjection,
      moneyBoundaryHash: 'a'.repeat(64),
      createdAt,
    });
    expect(journal).toMatchObject({
      source_run_id: 'backfill-run-1',
      sequence: 4,
      kind: 'projection_only',
      quest_id: questId,
      user_id: userId,
      preimage_state: null,
      preimage_projection: preimageProjection,
      money_boundary_hash: 'a'.repeat(64),
      created_at: createdAt,
    });
    expect(journal).not.toHaveProperty('conversion_id');
    expect(journal).not.toHaveProperty('source_event_key');
    expect(() =>
      assertQuestScoreJournalPreimagesIntact(journal as never),
    ).not.toThrow();
    expect(() =>
      assertQuestScoreJournalPreimagesIntact({
        ...journal,
        preimage_projection: { score: 999 },
      } as never),
    ).toThrow(/preimage journal drifted/i);

    const compensation = buildProjectionOnlyCompensation({
      rollbackRunId: 'rollback-run-1',
      sourceRunId: 'backfill-run-1',
      sourceJournalId: journalId,
      preimageProjection,
      createdAt,
    });
    expect(compensation).toMatchObject({
      rollback_run_id: 'rollback-run-1',
      source_run_id: 'backfill-run-1',
      source_journal_id: journalId,
      kind: 'projection_only_compensation',
      created_at: createdAt,
    });
    expect(compensation).not.toHaveProperty('event_key');
    expect(compensation).not.toHaveProperty('conversion_id');
  });

  it('rejects a rollback when an immutable journal row is missing', async () => {
    const questId = new Types.ObjectId('000000000000000000000111');
    const userId = new Types.ObjectId('000000000000000000000112');
    const base = {
      source_run_id: 'backfill-run-journal-root',
      kind: 'projection_only',
      quest_id: questId,
      projection_version: 1,
      user_id: userId,
      preimage_state: null,
      preimage_state_hash: 'a'.repeat(64),
      preimage_projection: null,
      preimage_projection_hash: 'b'.repeat(64),
      postimage_projection_hash: 'c'.repeat(64),
      money_boundary_hash: 'd'.repeat(64),
      created_at: BASE_TIME,
    } as const;
    const rows = [
      {
        ...base,
        _id: new Types.ObjectId('000000000000000000000113'),
        sequence: 0,
      },
      {
        ...base,
        _id: new Types.ObjectId('000000000000000000000114'),
        sequence: 1,
      },
    ];
    const expected = questScoreJournalEvidence(rows as never);

    expect(() =>
      assertQuestScoreJournalEvidence(
        [...rows].reverse() as never,
        expected.journalCount,
        expected.journalManifestHash,
      ),
    ).not.toThrow();
    expect(() =>
      assertQuestScoreJournalEvidence(
        rows.slice(0, 1) as never,
        expected.journalCount,
        expected.journalManifestHash,
      ),
    ).toThrow(/journal count or manifest drifted/i);

    const rollbackDrift = jest.fn();
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      manifests: new Map(),
      db: () => ({
        collection: () => ({
          find: () => ({
            sort: () => ({
              toArray: async () => rows.slice(0, 1),
            }),
          }),
          countDocuments: async () => 0,
        }),
      }),
      rollbackDrift,
    });
    const artifact = {
      action: 'backfill',
      run_id: 'backfill-run-journal-root',
      quest_id: String(questId),
      plan_checksum: 'e'.repeat(64),
      artifact_checksum: 'f'.repeat(64),
      journal_count: expected.journalCount,
      journal_manifest_hash: expected.journalManifestHash,
    } as const;
    await expect(
      runtime.inspectRollback(artifact, 'rollback-inspect-run'),
    ).rejects.toThrow(/journal count or manifest drifted/i);
    await expect(
      runtime.rollbackBatch(
        artifact,
        { run_id: 'rollback-apply-run' } as never,
        {} as never,
      ),
    ).rejects.toThrow(/journal count or manifest drifted/i);
    expect(rollbackDrift).not.toHaveBeenCalled();
  });

  it('binds Quest tasks, scoring window, and fallback offer economics', () => {
    const quest = {
      _id: new Types.ObjectId('6a43f952106c296bf96389be'),
      start_date: new Date('2026-06-30T17:00:00.000Z'),
      end_date: new Date('2026-07-31T17:00:00.000Z'),
      status: 'open',
      reward_model: 'legacy_v1',
      rewards: [],
      tasks: [
        {
          task_type: 'brand_purchase',
          merchant_id: 10,
          points: 20,
          enabled: true,
        },
      ],
      provisional_scoring: {
        policy: TRACKED_PENDING_POLICY,
        state: 'shadow' as const,
        projection_version: 1,
        window_start_at: new Date('2026-06-30T17:00:00.000Z'),
        window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
        arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
        frozen_at: null,
      },
    };
    const offers = [
      {
        _id: new Types.ObjectId('000000000000000000000121'),
        merchant_id: 10,
        extra_point: 20,
        disabled: false,
        status: 'approved',
        updatedAt: new Date('2026-07-01T00:00:00.000Z'),
      },
    ];
    const expected = questScoreOperationalEvidenceHash(quest, offers);

    expect(
      questScoreOperationalEvidenceHash(quest, [
        { ...offers[0], updatedAt: new Date('2026-07-02T00:00:00.000Z') },
      ]),
    ).toBe(expected);
    expect(
      questScoreOperationalEvidenceHash(
        {
          ...quest,
          tasks: [{ ...quest.tasks[0], points: 21 }],
        },
        offers,
      ),
    ).not.toBe(expected);
    expect(
      questScoreOperationalEvidenceHash(quest, [
        { ...offers[0], extra_point: 21 },
      ]),
    ).not.toBe(expected);
    expect(questScoreOperationalEvidenceHash(quest, [])).not.toBe(expected);
    expect(
      questScoreOperationalEvidenceHash(
        {
          ...quest,
          provisional_scoring: {
            ...quest.provisional_scoring,
            state: 'live' as const,
          },
        },
        offers,
      ),
    ).not.toBe(expected);
  });

  // Product rule, 6 Dec 2026: a quest starting on or after 1 Jan 2027 Bangkok
  // never reads a brand's own extra_point, so a change to one is not drift in
  // that quest's economics and must not stop its operator run. Its own tasks
  // still bind.
  it('given a January 2027 quest > then brand extra points do not bind and its tasks still do', () => {
    const quest = {
      _id: new Types.ObjectId('6a43f952106c296bf96389be'),
      start_date: new Date('2026-12-31T17:00:00.000Z'),
      end_date: new Date('2027-01-31T17:00:00.000Z'),
      status: 'open',
      reward_model: 'legacy_v1',
      rewards: [],
      tasks: [
        {
          task_type: 'brand_purchase',
          merchant_id: 10,
          points: 20,
          enabled: true,
        },
      ],
      provisional_scoring: null,
    };
    const offers = [
      {
        _id: new Types.ObjectId('000000000000000000000121'),
        merchant_id: 10,
        extra_point: 20,
        disabled: false,
        status: 'approved',
        updatedAt: new Date('2027-01-01T00:00:00.000Z'),
      },
    ];
    const expected = questScoreOperationalEvidenceHash(quest, offers);

    expect(
      questScoreOperationalEvidenceHash(quest, [
        { ...offers[0], extra_point: 21 },
      ]),
    ).toBe(expected);
    expect(questScoreOperationalEvidenceHash(quest, [])).toBe(expected);
    expect(
      questScoreOperationalEvidenceHash(
        { ...quest, tasks: [{ ...quest.tasks[0], points: 21 }] },
        offers,
      ),
    ).not.toBe(expected);
  });

  it('stops before batch writes when operational economics drift', async () => {
    const moneyBoundaryHash = jest.fn();
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      requireManifest: jest.fn(() => ({
        operationalEvidenceHash: 'a'.repeat(64),
      })),
      assertOperationalManifestCurrent: jest.fn(async () => {
        throw new Error(
          'Quest scoring economics or window drifted before batch apply.',
        );
      }),
      moneyBoundaryHash,
    });

    await expect(
      runtime.applyBatch(
        { action: 'backfill', run_id: 'drift-run' } as never,
        {} as never,
      ),
    ).rejects.toThrow(/economics or window drifted/i);
    expect(moneyBoundaryHash).not.toHaveBeenCalled();
  });

  it('accepts each authoritative reconciliation cycle exactly once', () => {
    expect(() =>
      assertUniqueAuthoritativeReconciliationCycle(null),
    ).not.toThrow();
    expect(() =>
      assertUniqueAuthoritativeReconciliationCycle({
        run_id: 'reconcile-run-1',
      }),
    ).toThrow(/already has an immutable receipt/i);
  });

  it('rejects lease or projection drift before reconciliation apply', () => {
    const completedAt = new Date('2026-08-07T17:00:00.000Z');
    const now = new Date('2026-08-07T17:01:00.000Z');
    const cleanLease = { last_reconciliation_at: completedAt };
    expect(() =>
      assertQuestScoreReconciliationLeaseCurrent(cleanLease, completedAt, now),
    ).not.toThrow();
    expect(() =>
      assertQuestScoreReconciliationLeaseCurrent(
        { ...cleanLease, reconciliation_cursor_id: new Types.ObjectId() },
        completedAt,
        now,
      ),
    ).toThrow(/lease drifted/i);

    const expected = {
      source_manifest_hash: 'a'.repeat(64),
      ranked_rows_hash: 'b'.repeat(64),
      pointer_lag: 0,
    };
    expect(() =>
      assertQuestScoreReconciliationEvidenceCurrent(expected, expected),
    ).not.toThrow();
    expect(() =>
      assertQuestScoreReconciliationEvidenceCurrent(expected, {
        ...expected,
        ranked_rows_hash: 'c'.repeat(64),
      }),
    ).toThrow(/evidence drifted/i);

    const manifestInput = {
      completedAt,
      gaps: [
        {
          conversion: {
            _id: new Types.ObjectId('000000000000000000000131'),
          },
          sourcePayloadHash: 'd'.repeat(64),
        },
      ],
      all: [
        {
          conversion: {
            _id: new Types.ObjectId('000000000000000000000131'),
          },
          sourcePayloadHash: 'd'.repeat(64),
        },
      ],
      pointOnlyUserIds: [new Types.ObjectId('000000000000000000000132')],
      pendingJobs: 0,
      failedJobs: 0,
      quarantine: 0,
      operationalEvidenceHash: 'e'.repeat(64),
    };
    const inspected = questScoreReconciliationManifestHashes(manifestInput);
    const applied = questScoreReconciliationManifestHashes(manifestInput);
    expect(applied).toEqual(inspected);
    expect(
      questScoreReconciliationManifestHashes({
        ...manifestInput,
        operationalEvidenceHash: 'f'.repeat(64),
      }),
    ).not.toEqual(inspected);
  });

  it('builds canonical evidence from positive-score users with stable tie ordering', () => {
    const firstUser = new Types.ObjectId('000000000000000000000001');
    const secondUser = new Types.ObjectId('000000000000000000000002');
    const tiedRows = [
      {
        user_id: secondUser,
        conversion_points: 80,
        merchant_bonus_points: 20,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 100,
        source_high_water: 'event-2',
      },
      {
        user_id: firstUser,
        conversion_points: 90,
        merchant_bonus_points: 10,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 100,
        source_high_water: 'event-1',
      },
    ];
    const zeroScore = {
      user_id: new Types.ObjectId('000000000000000000000003'),
      conversion_points: 0,
      merchant_bonus_points: 0,
      threshold_bonus_points: 0,
      referral_points: 0,
      social_points: 0,
      score: 0,
      source_high_water: 'event-3',
    };

    const canonical = canonicalQuestScoreProjectionEvidence(tiedRows);
    expect(
      canonicalQuestScoreProjectionEvidence([
        zeroScore,
        ...tiedRows.slice().reverse(),
      ]),
    ).toEqual(canonical);

    const swappedUserIds = canonicalQuestScoreProjectionEvidence([
      { ...tiedRows[0], user_id: firstUser },
      { ...tiedRows[1], user_id: secondUser },
    ]);
    expect(swappedUserIds.projectionHash).not.toBe(canonical.projectionHash);
    expect(swappedUserIds.rankedLeaderboardHash).not.toBe(
      canonical.rankedLeaderboardHash,
    );
    expect(canonical.rankedRows).toHaveLength(2);
    expect(canonical.rankedRows.map((row) => row.rank)).toEqual([1, 2]);
    expect(canonical.rankedRows[0].user_key).not.toContain(String(firstUser));
    expect(canonical.tieCohorts).toMatchObject([
      {
        score: 100,
        start_rank: 1,
        end_rank: 2,
      },
    ]);
    expect(canonical.tieCohorts[0].cohort_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(canonical.tieCohortsHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('keeps complete deterministic freeze evidence above one thousand ranked users', () => {
    const rows = Array.from({ length: 1_001 }, (_, index) => ({
      user_id: new Types.ObjectId((index + 1).toString(16).padStart(24, '0')),
      conversion_points: 1_001 - index,
      merchant_bonus_points: 0,
      threshold_bonus_points: 0,
      referral_points: 0,
      social_points: 0,
      score: 1_001 - index,
      source_high_water: `event-${index + 1}`,
    }));

    const evidence = canonicalQuestScoreProjectionEvidence(rows);

    expect(evidence.rankedRows).toHaveLength(1_001);
    expect(evidence.rankedRows[evidence.rankedRows.length - 1]?.rank).toBe(
      1_001,
    );
    expect(evidence.rankedRowsHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('replaces pre-apply leaderboard evidence with the transactional postimage', () => {
    const beforeProjection = canonicalQuestScoreProjectionEvidence([]);
    const postProjection = canonicalQuestScoreProjectionEvidence([
      {
        user_id: new Types.ObjectId('000000000000000000000301'),
        conversion_points: 100,
        merchant_bonus_points: 0,
        threshold_bonus_points: 0,
        referral_points: 0,
        social_points: 0,
        score: 100,
        source_high_water: 'post-event',
      },
    ]);
    const applied = buildAppliedQuestScoreInspection(
      {
        counts: {
          eligible: 1,
          excluded: 0,
          ambiguous: 0,
          quarantined: 0,
          events: 0,
          states: 0,
        },
        classification_hash: 'a'.repeat(64),
        projection_hash: beforeProjection.projectionHash,
        ranked_leaderboard_hash: beforeProjection.rankedLeaderboardHash,
        ranked_rows: beforeProjection.rankedRows,
        ranked_rows_hash: beforeProjection.rankedRowsHash,
        tie_cohorts: beforeProjection.tieCohorts,
        tie_cohorts_hash: beforeProjection.tieCohortsHash,
        complete: false,
        pointer_lag: 1,
      },
      postProjection,
      { events: 1, states: 1 },
      1,
      'backfill',
      'b'.repeat(64),
    );

    expect(applied).toMatchObject({
      projection_hash: postProjection.projectionHash,
      ranked_leaderboard_hash: postProjection.rankedLeaderboardHash,
      ranked_rows_hash: postProjection.rankedRowsHash,
      tie_cohorts_hash: postProjection.tieCohortsHash,
      complete: true,
      pointer_lag: 0,
      counts: { events: 1, states: 1 },
    });
    expect(applied.projection_hash).not.toBe(beforeProjection.projectionHash);
  });

  it('derives deterministic, generation-scoped keys for rollback replays', () => {
    const input = {
      quest_id: '000000000000000000000101',
      conversion_id: '000000000000000000000102',
      source_payload_hash: 'a'.repeat(64),
      epoch: 1,
      delta: 100,
    };
    const natural = questScoreTransitionEventKey(input);
    const firstReplay = questScoreTransitionEventKey(input, 1);
    const secondReplay = questScoreTransitionEventKey(input, 2);

    expect(questScoreTransitionEventKey(input)).toBe(natural);
    expect(new Set([natural, firstReplay, secondReplay]).size).toBe(3);
    expect(firstReplay).toBe(questScoreTransitionEventKey(input, 1));
    expect(
      resolveQuestScoreTransitionEventKey(input, {
        naturalEventExists: false,
        compensationCount: 0,
        replayEventExists: false,
      }),
    ).toEqual({ eventKey: natural });
    expect(() =>
      resolveQuestScoreTransitionEventKey(input, {
        naturalEventExists: true,
        compensationCount: 0,
        replayEventExists: false,
      }),
    ).toThrow(/without matching state projection/i);
    expect(
      resolveQuestScoreTransitionEventKey(input, {
        naturalEventExists: true,
        compensationCount: 1,
        replayEventExists: false,
      }),
    ).toEqual({ eventKey: firstReplay, replayGeneration: 1 });
    expect(() =>
      resolveQuestScoreTransitionEventKey(input, {
        naturalEventExists: true,
        compensationCount: 1,
        replayEventExists: true,
      }),
    ).toThrow(/replay event exists/i);
  });

  it('reapplies a rejected-stale transition after rollback using compensation lineage', async () => {
    const previousAllowlist = process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
    const questId = new Types.ObjectId('000000000000000000000201');
    const conversionId = new Types.ObjectId('000000000000000000000202');
    const userId = new Types.ObjectId('000000000000000000000203');
    process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = String(questId);
    const scoring = {
      policy: TRACKED_PENDING_POLICY,
      state: 'shadow' as const,
      projection_version: 1,
      window_start_at: new Date('2026-06-30T17:00:00.000Z'),
      window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
      arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
      frozen_at: null,
    };
    const previousState = {
      _id: new Types.ObjectId('000000000000000000000204'),
      user_id: userId,
      score_active: true,
      frozen_score: 100,
      epoch: 1,
      source_payload_hash: 'p'.repeat(64),
      source_transition_version: 1,
      score_input_hash: 'i'.repeat(64),
      score_conversion_at: new Date('2026-07-01T00:00:00.000Z'),
    };
    const rejectedSourceHash = 'r'.repeat(64);
    const query = (value: unknown) => ({
      lean: jest.fn(async () => value),
    });
    const stateModel = {
      findOne: jest.fn(() => query(previousState)),
      updateOne: jest.fn(async () => ({ matchedCount: 1 })),
    };
    const eventModel = {
      findOne: jest
        .fn()
        .mockResolvedValueOnce({ event_key: 'natural-event' })
        .mockResolvedValueOnce(null),
      collection: {
        countDocuments: jest.fn(async () => 1),
      },
      create: jest.fn(async (rows: unknown[]) => rows),
    };
    const service = new QuestProvisionalScoreService(
      {
        findById: jest.fn(() =>
          query({ _id: questId, provisional_scoring: scoring }),
        ),
      } as never,
      { findById: jest.fn(() => query({ _id: conversionId })) } as never,
      {} as never,
      {} as never,
      {} as never,
      eventModel as never,
      stateModel as never,
      {} as never,
      {} as never,
      { sourcePayloadHash: jest.fn(() => rejectedSourceHash) } as never,
    );
    const projectionRebuild = jest
      .spyOn(service, 'rebuildUserProjectionInSession')
      .mockResolvedValue({ score: 0 } as never);
    try {
      const result = await service.applyPreparedInSession(
        {
          outcome: 'apply',
          quest_id: questId,
          conversion_id: conversionId,
          user_id: userId,
          projection_version: 1,
          quest_config_hash: questScoreScoringConfigHash(scoring),
          source_payload_hash: rejectedSourceHash,
          score_input_hash: 's'.repeat(64),
          score_conversion_at: new Date('2026-07-01T00:00:00.000Z'),
          canonical_provider_identity: 'involve:conversion-202',
          observed_at: new Date('2026-08-01T00:00:00.000Z'),
          status: 'rejected',
          classification: 'terminal',
          reason: 'terminal_rejected',
          score_active: false,
          score: 100,
          merchant_id: 202,
          fx: {
            currency: 'THB',
            rate: 1,
            source: 'source_snapshot',
            as_of: new Date('2026-07-01T00:00:00.000Z'),
          },
          source_authoritative: true,
          source_transition_version: 2,
        },
        {} as never,
      );

      expect(result).toEqual({
        outcome: 'applied',
        delta: -100,
        projection_score: 0,
      });
      expect(eventModel.collection.countDocuments).toHaveBeenCalledWith(
        expect.objectContaining({
          source_payload_hash: rejectedSourceHash,
          event_kind: 'operator_compensation',
        }),
        expect.any(Object),
      );
      expect(eventModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            event_kind: 'score_transition_replay',
            replay_generation: 1,
            source_payload_hash: rejectedSourceHash,
            delta: -100,
          }),
        ],
        expect.any(Object),
      );
      expect(stateModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: previousState._id,
          source_payload_hash: previousState.source_payload_hash,
        }),
        {
          $set: expect.objectContaining({
            score_active: false,
            frozen_score: 100,
            source_payload_hash: rejectedSourceHash,
          }),
        },
        expect.any(Object),
      );
      expect(projectionRebuild).toHaveBeenCalledTimes(1);
    } finally {
      if (previousAllowlist === undefined) {
        delete process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
      } else {
        process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = previousAllowlist;
      }
    }
  });

  it('continues more than ten point-only users after conversion sources are exhausted', () => {
    const pointOnlyUsers = Array.from(
      { length: 15 },
      (_value, index) =>
        new Types.ObjectId((index + 1).toString(16).padStart(24, '0')),
    );
    const first = selectQuestScoreResumableBatch([], pointOnlyUsers, 10);
    expect(first).toMatchObject({
      conversions: [],
      conversionSourceExhausted: true,
      completeBeforeApply: false,
      pointerLag: 15,
    });
    expect(first.pointOnlyUsers).toHaveLength(10);

    const firstAppliedCursor = resolveQuestScoreSourceCursorProgress(
      null,
      undefined,
      true,
    );
    expect(firstAppliedCursor).toEqual({
      rawWatermark: undefined,
      conversionSourceExhausted: true,
    });
    const persistedFirstCursor = {
      source_high_water: null,
      conversion_source_exhausted: firstAppliedCursor.conversionSourceExhausted,
    };
    expect(
      questScoreResumeSourceCandidates(
        [candidate('000000000000000000000099', 'pending')],
        persistedFirstCursor,
      ),
    ).toEqual([]);

    const second = selectQuestScoreResumableBatch(
      [],
      pointOnlyUsers.slice(10),
      10,
    );
    expect(second.pointOnlyUsers).toHaveLength(5);
    expect(second.pointerLag).toBe(5);
    const secondAppliedCursor = resolveQuestScoreSourceCursorProgress(
      persistedFirstCursor,
      undefined,
      true,
    );
    expect(secondAppliedCursor).toEqual(firstAppliedCursor);
    const final = selectQuestScoreResumableBatch([], [], 10);
    expect(final).toMatchObject({
      conversionSourceExhausted: true,
      completeBeforeApply: true,
      pointerLag: 0,
    });
  });

  it('excludes a compensated cursor before a later resume', async () => {
    const earlierCursor = {
      source_high_water: {
        created_at: BASE_TIME,
        id: new Types.ObjectId('000000000000000000000501'),
      },
      conversion_source_exhausted: false,
    };
    const sourceCursorId = new Types.ObjectId('000000000000000000000504');
    const findOne = jest.fn(
      async (
        filter: Record<string, unknown>,
        options?: { session?: unknown },
      ) => {
        if (filter.run_id) {
          expect(filter).toMatchObject({
            run_id: 'source-backfill-run',
            rolled_back_at: { $exists: false },
          });
          return { _id: sourceCursorId };
        }
        if (options?.session) {
          return { _id: sourceCursorId };
        }
        expect(filter).toMatchObject({
          action: { $in: ['backfill', 'resume'] },
          rolled_back_at: { $exists: false },
        });
        return earlierCursor;
      },
    );
    const updateOne = jest.fn(async () => ({ modifiedCount: 1 }));
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      db: () => ({
        collection: () => ({ findOne, updateOne }),
      }),
    });
    await (
      runtime as unknown as {
        compensateSourceCursor(
          artifact: Record<string, unknown>,
          plan: Record<string, unknown>,
          session: unknown,
        ): Promise<void>;
      }
    ).compensateSourceCursor(
      {
        run_id: 'source-backfill-run',
        quest_id: '000000000000000000000502',
      },
      { run_id: 'rollback-source-backfill-run' },
      {},
    );
    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: sourceCursorId,
        rolled_back_at: { $exists: false },
      },
      {
        $set: expect.objectContaining({
          rollback_run_id: 'rollback-source-backfill-run',
          rolled_back_at: expect.any(Date),
        }),
      },
      { session: {} },
    );
    const cursor = await (
      runtime as unknown as {
        latestBackfillCursor(quest: {
          _id: Types.ObjectId;
        }): Promise<typeof earlierCursor>;
      }
    ).latestBackfillCursor({
      _id: new Types.ObjectId('000000000000000000000502'),
    });
    const replayCandidate = candidate('000000000000000000000503', 'pending');
    replayCandidate.conversion.datetime_conversion = new Date(
      BASE_TIME.getTime() + 1,
    );

    expect(questScoreResumeSourceCandidates([replayCandidate], cursor)).toEqual(
      [replayCandidate],
    );
  });

  it('rejects canary rollback after a later active batch cursor', async () => {
    const firstCursorId = new Types.ObjectId('000000000000000000000511');
    const laterCursorId = new Types.ObjectId('000000000000000000000512');
    const findOne = jest
      .fn()
      .mockResolvedValueOnce({ _id: firstCursorId })
      .mockResolvedValueOnce({ _id: laterCursorId });
    const updateOne = jest.fn();
    const runtime = Object.create(
      QuestProvisionalScoreOperatorRuntime.prototype,
    ) as QuestProvisionalScoreOperatorRuntime & Record<string, unknown>;
    Object.assign(runtime, {
      db: () => ({
        collection: () => ({ findOne, updateOne }),
      }),
    });

    await expect(
      (
        runtime as unknown as {
          compensateSourceCursor(
            artifact: Record<string, unknown>,
            plan: Record<string, unknown>,
            session: unknown,
          ): Promise<void>;
        }
      ).compensateSourceCursor(
        {
          action: 'canary',
          run_id: 'source-canary-c1',
          quest_id: '000000000000000000000513',
        },
        { run_id: 'rollback-source-canary-c1' },
        {},
      ),
    ).rejects.toThrow(/later active cursor dependency/i);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('resolves every operator runtime dependency when only Mongoose tokens are provided', async () => {
    const aggregate = jest.fn().mockResolvedValue([]);
    const collection = jest.fn().mockReturnValue({
      find: () => ({ toArray: async () => [] }),
    });
    const findById = jest.fn().mockReturnValue({ lean: async () => null });
    const conversionQuery = {
      select: () => conversionQuery,
      sort: () => conversionQuery,
      lean: async () => [],
    };
    const find = jest.fn().mockReturnValue(conversionQuery);
    const models: Record<string, unknown> = {
      [QuestUserScoreProjection.name]: { aggregate },
      [Quest.name]: { findById },
      [Conversion.name]: { find },
    };
    let builder = Test.createTestingModule({
      imports: [operatorModule('mongodb://127.0.0.1:27017/unused')],
    })
      .overrideProvider(getConnectionToken())
      .useValue({ db: { collection }, close: async () => {} });
    for (const model of QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS) {
      builder = builder
        .overrideProvider(getModelToken(model.name))
        .useValue(models[model.name] ?? {});
    }
    const moduleRef = await builder.compile();

    try {
      const runtime = moduleRef.get(QuestProvisionalScoreOperatorRuntime);
      const port = moduleRef.get(QuestProvisionalScoreOperatorPort);
      expect((runtime as unknown as { evidence: unknown }).evidence).toBe(port);
      expect(port).toBeInstanceOf(MongoQuestProvisionalScoreOperatorAdapter);
      await expect(port.readFallbackOffers()).resolves.toEqual([]);
      expect(collection).toHaveBeenCalledWith('offers');
      await expect(
        port.readRankedProjections(new Types.ObjectId(), 1),
      ).resolves.toEqual([]);
      expect(aggregate).toHaveBeenCalledTimes(1);
      await expect(port.readQuest(new Types.ObjectId())).resolves.toBeNull();
      expect(findById).toHaveBeenCalledTimes(1);
      await expect(
        port.readWindowConversions({
          start: BASE_TIME,
          endExclusive: BASE_TIME,
        }),
      ).resolves.toEqual([]);
      expect(find).toHaveBeenCalledTimes(1);
    } finally {
      await moduleRef.close();
    }
  });

  it('gives the runtime a score service on the injected engine and transaction port (#6929 review H1)', async () => {
    let builder = Test.createTestingModule({
      imports: [operatorModule('mongodb://127.0.0.1:27017/unused')],
    })
      .overrideProvider(getConnectionToken())
      .useValue({ close: async () => {} });
    for (const model of QUEST_PROVISIONAL_SCORE_OPERATOR_MODELS) {
      builder = builder
        .overrideProvider(getModelToken(model.name))
        .useValue(namedModel(model.name));
    }
    const moduleRef = await builder.compile();

    try {
      const runtime = moduleRef.get(QuestProvisionalScoreOperatorRuntime);
      const service = (runtime as unknown as { scoreService: unknown })
        .scoreService;
      expect(service).toBe(moduleRef.get(QuestProvisionalScoreService));
      const wired = service as unknown as {
        engine: QuestProvisionalScoreEnginePort;
        transactions: unknown;
        fxProvider: unknown;
        coordinator: unknown;
      };
      const engine = wired.engine;
      const id = new Types.ObjectId('000000000000000000000601');
      expect({
        quest: await answerOf(() => engine.findQuestById(id)),
        conversion: await answerOf(() => engine.findConversionById(id)),
        point: await answerOf(() => engine.findPointById(id)),
        offers: await answerOf(() => engine.findOffers({})),
        event: await answerOf(() => engine.findEvent({})),
        state: await answerOf(() => engine.findState({})),
        projection: await answerOf(() => engine.findProjection({})),
        lease: await answerOf(() =>
          engine.acquirePointGapLease('k', BASE_TIME, 'owner', BASE_TIME),
        ),
      }).toEqual({
        quest: { model: Quest.name },
        conversion: { model: Conversion.name },
        point: { model: Point.name },
        offers: [Offer.name],
        event: { model: QuestConversionScoreEvent.name },
        state: { model: QuestConversionScoreState.name },
        projection: { model: QuestUserScoreProjection.name },
        lease: { model: QuestProvisionalScoreLease.name },
      });
      expect(wired.transactions).toBeInstanceOf(MongoTransactionAdapter);
      expect(wired.fxProvider).toBe(moduleRef.get(QUEST_FX_RATE_PROVIDER));
      expect(wired.coordinator).toBe(
        moduleRef.get(QuestProvisionalScoreCoordinator),
      );
    } finally {
      await moduleRef.close();
    }
  });
});
