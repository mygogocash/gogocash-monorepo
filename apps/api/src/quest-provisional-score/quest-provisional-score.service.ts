import { createHash } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import {
  Quest,
  QuestDocument,
  QuestProvisionalScoring,
  QuestTask,
} from 'src/point/schemas/quest.schema';
import { canonicalConversionIdentity } from 'src/quest-task-engine/conversion-provider-identity';
import {
  QUEST_FX_RATE_PROVIDER,
  QuestFxQuote,
  QuestFxRateProvider,
} from 'src/quest-task-engine/quest-fx-rate.provider';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';

import {
  classifyQuestScoreCandidate,
  decideQuestScoreSnapshot,
  deriveQuestScoreTransition,
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
  provisionalScoreQuestIds,
  questScoreComputationStrategy,
  scoreFromFx,
  stableScorePayloadHash,
  TRACKED_PENDING_POLICY,
} from './quest-provisional-score.policy';
import { resolveEconomicsEpoch } from './quest-economics-snapshot';
import {
  isPricedBrandTask,
  resolveMerchantBonusPoints,
} from './quest-merchant-bonus-overlay';
import { normalizeHiddenBackupOfferIds } from '../point/quest-hidden-backup-brands';
import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import {
  QuestPointSourceRow,
  questPointSourceTimestamp,
  questReferralAwardQuestId,
  questReferralPointSourceFilter,
  questRefreshAccepts,
  questRefreshCandidateFilter,
  questRefreshGraceInstant,
  summarizeQuestPointSources,
} from './quest-provisional-score.point-source';
import {
  QuestConversionScoreEvent,
  QuestConversionScoreEventDocument,
} from './schemas/quest-conversion-score-event.schema';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateDocument,
} from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJobDocument } from './schemas/quest-provisional-score-job.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionDocument,
} from './schemas/quest-user-score-projection.schema';

type PreparedScoreJob =
  | { outcome: 'duplicate' }
  | { outcome: 'stale' }
  | { outcome: 'frozen' }
  | { outcome: 'grace_closed' }
  | {
      outcome: 'superseded';
      conversion: Record<string, unknown>;
    }
  | {
      outcome: 'apply';
      quest_id: Types.ObjectId;
      conversion_id: Types.ObjectId;
      user_id: Types.ObjectId;
      projection_version: number;
      quest_config_hash: string;
      source_payload_hash: string;
      score_input_hash: string;
      score_conversion_at: Date;
      canonical_provider_identity: string;
      observed_at: Date;
      status: string;
      classification: string;
      reason: string;
      score_active: boolean;
      score: number;
      merchant_id: number;
      fx: QuestFxQuote & { currency: string };
      source_authoritative: boolean;
      source_transition_version?: number;
    };

export type QuestScoreApplyResult = {
  outcome: 'applied' | 'duplicate';
  delta: number;
  projection_score: number;
};

export function questScoreTransitionEventKey(
  input: {
    quest_id: string;
    conversion_id: string;
    source_payload_hash: string;
    epoch: number;
    delta: number;
  },
  replayGeneration = 0,
): string {
  return stableScorePayloadHash({
    ...input,
    ...(replayGeneration > 0 ? { replay_generation: replayGeneration } : {}),
  });
}

export function resolveQuestScoreTransitionEventKey(
  input: Parameters<typeof questScoreTransitionEventKey>[0],
  evidence: {
    naturalEventExists: boolean;
    compensationCount: number;
    replayEventExists: boolean;
  },
): { eventKey: string; replayGeneration?: number } {
  if (!evidence.naturalEventExists) {
    return { eventKey: questScoreTransitionEventKey(input) };
  }
  if (evidence.compensationCount < 1) {
    throw new Error(
      'Quest score event exists without matching state projection.',
    );
  }
  const replayGeneration = evidence.compensationCount;
  const eventKey = questScoreTransitionEventKey(input, replayGeneration);
  if (evidence.replayEventExists) {
    throw new Error(
      'Quest score replay event exists without matching state projection.',
    );
  }
  return { eventKey, replayGeneration };
}

export class QuestProvisionalScoreQuarantineError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'QuestProvisionalScoreQuarantineError';
  }
}

@Injectable()
export class QuestProvisionalScoreService {
  constructor(
    @InjectModel(Quest.name)
    private readonly questModel: Model<QuestDocument>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(Point.name)
    private readonly pointModel: Model<Point>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(QuestConversionScoreEvent.name)
    private readonly eventModel: Model<QuestConversionScoreEventDocument>,
    @InjectModel(QuestConversionScoreState.name)
    private readonly stateModel: Model<QuestConversionScoreStateDocument>,
    @InjectModel(QuestUserScoreProjection.name)
    private readonly projectionModel: Model<QuestUserScoreProjectionDocument>,
    @Inject(QUEST_FX_RATE_PROVIDER)
    private readonly fxProvider: QuestFxRateProvider,
    private readonly coordinator: QuestProvisionalScoreCoordinator,
    @Optional()
    @Inject(UserReadPort)
    private readonly userRead?: UserReadPort,
  ) {}

  async prepare(
    job: QuestProvisionalScoreJobDocument,
  ): Promise<PreparedScoreJob> {
    if (provisionalScoreMode() === 'off') {
      throw new QuestProvisionalScoreQuarantineError('score_mode_off');
    }
    const [quest, conversion] = await Promise.all([
      this.questModel.findById(job.quest_id).lean(),
      this.conversionModel.findById(job.conversion_id).lean(),
    ]);
    if (!quest || !conversion) {
      throw new QuestProvisionalScoreQuarantineError(
        !quest ? 'quest_not_found' : 'conversion_not_found',
      );
    }
    const config = this.assertQuestConfig(quest);
    if (config.state === 'frozen') return { outcome: 'frozen' };
    if (job.observed_at >= config.arrival_grace_end_at) {
      // The ranking closes at the grace boundary even if the reviewed
      // operator freeze follows a few moments later. Provider updates
      // observed after that boundary remain audit observations only.
      return { outcome: 'grace_closed' };
    }
    const conversionRecord = conversion as unknown as Record<string, unknown>;
    const sourcePayloadHash =
      this.coordinator.sourcePayloadHash(conversionRecord);
    if (sourcePayloadHash !== job.source_payload_hash) {
      return { outcome: 'superseded', conversion: conversionRecord };
    }
    const previous = await this.stateModel
      .findOne({
        quest_id: quest._id,
        conversion_id: conversion._id,
        projection_version: config.projection_version,
      })
      .lean();
    const sourceTransitionVersion = Number(job.source_transition_version);
    const hasSourceTransitionVersion =
      Number.isInteger(sourceTransitionVersion) && sourceTransitionVersion > 0;
    const snapshotDecision = decideQuestScoreSnapshot({
      previous_payload_hash: previous?.source_payload_hash,
      previous_transition_version: previous?.source_transition_version,
      incoming_payload_hash: sourcePayloadHash,
      incoming_transition_version: hasSourceTransitionVersion
        ? sourceTransitionVersion
        : undefined,
      incoming_authoritative: job.source_authoritative === true,
    });
    if (snapshotDecision === 'duplicate') return { outcome: 'duplicate' };
    if (snapshotDecision === 'stale') return { outcome: 'stale' };
    if (snapshotDecision === 'version_conflict') {
      throw new QuestProvisionalScoreQuarantineError(
        'provider_version_payload_conflict',
      );
    }
    if (snapshotDecision === 'ordering_ambiguous') {
      throw new QuestProvisionalScoreQuarantineError(
        'provider_order_ambiguous',
      );
    }

    let classification = classifyQuestScoreCandidate(
      {
        status: conversion.conversion_status,
        conversion_at: conversion.datetime_conversion,
        observed_at: job.observed_at,
        user_id: conversion.user_id,
        sale_amount: conversion.sale_amount,
        payout: conversion.payout,
        flagged: conversion.flagged,
        flag_reason: conversion.flag_reason,
        synthetic: conversion.quest_synthetic_reward,
      },
      config,
    );
    let canonicalProviderIdentity: string;
    try {
      canonicalProviderIdentity = canonicalConversionIdentity(conversionRecord);
    } catch {
      if (!previous?.canonical_provider_identity) {
        throw new QuestProvisionalScoreQuarantineError(
          'invalid_provider_identity',
        );
      }
      canonicalProviderIdentity = previous.canonical_provider_identity;
      classification = {
        classification: 'quarantined',
        normalized_status: classification.normalized_status,
        score_active: false,
        reason: 'invalid_provider_identity',
      };
    }
    const rawUserId = conversion.user_id ?? previous?.user_id;
    if (!rawUserId || !Types.ObjectId.isValid(String(rawUserId))) {
      throw new QuestProvisionalScoreQuarantineError(
        classification.reason === 'missing_user_attribution'
          ? 'missing_user_attribution'
          : 'invalid_user_attribution',
      );
    }
    if (previous?.user_id && String(previous.user_id) !== String(rawUserId)) {
      throw new QuestProvisionalScoreQuarantineError(
        'conflicting_user_attribution',
      );
    }
    const reader =
      this.userRead ?? new MongoUserReadAdapter(this.userModel as never);
    if (!(await reader.existsById(String(rawUserId)))) {
      if (!previous) {
        throw new QuestProvisionalScoreQuarantineError(
          'missing_user_attribution',
        );
      }
      classification = {
        classification: 'unlinked',
        normalized_status: classification.normalized_status,
        score_active: false,
        reason: 'missing_user_attribution',
      };
    }

    const currency =
      typeof conversion.currency === 'string'
        ? conversion.currency.trim().toUpperCase()
        : '';
    const scoreConversionAt = resolveQuestScoreConversionAt(
      conversion.datetime_conversion,
      previous?.score_conversion_at,
    );
    if (!scoreConversionAt) {
      throw new QuestProvisionalScoreQuarantineError('missing_conversion_time');
    }
    const scoreInputHash = stableScorePayloadHash({
      sale_amount: Number(conversion.sale_amount),
      currency,
      conversion_at: scoreConversionAt.toISOString(),
    });
    let score = Number(previous?.frozen_score ?? 0);
    let fx: QuestFxQuote & { currency: string } = previous
      ? {
          currency: previous.fx_currency,
          rate: previous.fx_rate_to_thb,
          source: previous.fx_source,
          as_of: previous.fx_as_of,
        }
      : {
          currency,
          rate: 0,
          source: 'not_scored',
          as_of: scoreConversionAt,
        };
    if (classification.score_active) {
      if (!/^[A-Z]{3}$/.test(currency)) {
        if (!previous?.score_active) {
          throw new QuestProvisionalScoreQuarantineError(
            'unsupported_or_unavailable_fx',
          );
        }
        classification = {
          classification: 'quarantined',
          normalized_status: classification.normalized_status,
          score_active: false,
          reason: 'unsupported_or_unavailable_fx',
        };
      }
    }
    if (classification.score_active) {
      const computationStrategy = questScoreComputationStrategy({
        previous,
        score_input_hash: scoreInputHash,
        currency,
        conversion_at: scoreConversionAt,
      });
      if (
        computationStrategy === 'reuse_score' &&
        Number.isFinite(previous?.frozen_score)
      ) {
        score = previous.frozen_score;
      } else {
        const legacy = previous
          ? []
          : await this.pointModel
              .find({
                conversion_id: conversion.conversion_id,
                action: 'purchase',
                type: 'add',
              })
              .select('point user_id')
              .limit(2)
              .lean();
        if (legacy.length > 1) {
          throw new QuestProvisionalScoreQuarantineError(
            'ambiguous_legacy_purchase_points',
          );
        }
        if (legacy.length === 1) {
          if (String(legacy[0]?.user_id ?? '') !== String(rawUserId)) {
            throw new QuestProvisionalScoreQuarantineError(
              'conflicting_legacy_point_attribution',
            );
          }
          score = Number(legacy[0]?.point);
          if (!Number.isFinite(score) || score < 0) {
            throw new QuestProvisionalScoreQuarantineError(
              'invalid_legacy_purchase_points',
            );
          }
          fx = {
            currency,
            rate: currency === 'THB' ? 1 : 0,
            source: 'legacy_purchase_point',
            as_of: scoreConversionAt,
          };
        } else {
          const quote =
            computationStrategy === 'reuse_fx' && previous
              ? {
                  rate: previous.fx_rate_to_thb,
                  source: previous.fx_source,
                  as_of: previous.fx_as_of,
                }
              : await this.fxProvider.quoteToThb(currency, scoreConversionAt);
          const computed = quote
            ? scoreFromFx(Number(conversion.sale_amount), quote.rate)
            : null;
          if (!quote || computed === null) {
            if (!previous?.score_active) {
              throw new QuestProvisionalScoreQuarantineError(
                'unsupported_or_unavailable_fx',
              );
            }
            classification = {
              classification: 'quarantined',
              normalized_status: classification.normalized_status,
              score_active: false,
              reason: 'unsupported_or_unavailable_fx',
            };
          } else {
            score = computed;
            fx = { ...quote, currency };
          }
        }
      }
    }

    return {
      outcome: 'apply',
      quest_id: new Types.ObjectId(String(quest._id)),
      conversion_id: new Types.ObjectId(String(conversion._id)),
      user_id: new Types.ObjectId(String(rawUserId)),
      projection_version: config.projection_version,
      quest_config_hash: questScoreScoringConfigHash(config),
      source_payload_hash: sourcePayloadHash,
      score_input_hash: scoreInputHash,
      score_conversion_at: scoreConversionAt,
      canonical_provider_identity: canonicalProviderIdentity,
      observed_at: job.observed_at,
      status: classification.normalized_status,
      classification: classification.classification,
      reason: classification.reason,
      score_active: classification.score_active,
      score,
      merchant_id: Number(conversion.merchant_id ?? 0),
      fx,
      source_authoritative: job.source_authoritative === true,
      ...(hasSourceTransitionVersion
        ? { source_transition_version: sourceTransitionVersion }
        : {}),
    };
  }

  async applyPreparedInSession(
    prepared: Extract<PreparedScoreJob, { outcome: 'apply' }>,
    session: ClientSession,
  ): Promise<QuestScoreApplyResult> {
    const [quest, conversion, previous] = await Promise.all([
      this.questModel.findById(prepared.quest_id, null, { session }).lean(),
      this.conversionModel
        .findById(prepared.conversion_id, null, { session })
        .lean(),
      this.stateModel
        .findOne(
          {
            quest_id: prepared.quest_id,
            conversion_id: prepared.conversion_id,
            projection_version: prepared.projection_version,
          },
          null,
          { session },
        )
        .lean(),
    ]);
    if (!quest || !conversion) {
      throw new Error('Quest score source disappeared before commit.');
    }
    const config = this.assertQuestConfig(quest);
    if (
      config.state === 'frozen' ||
      config.projection_version !== prepared.projection_version ||
      questScoreScoringConfigHash(config) !== prepared.quest_config_hash
    ) {
      throw new Error('Quest score configuration drifted before commit.');
    }
    const currentPayloadHash = this.coordinator.sourcePayloadHash(
      conversion as unknown as Record<string, unknown>,
    );
    if (currentPayloadHash !== prepared.source_payload_hash) {
      throw new Error('Quest score source drifted before commit.');
    }
    const snapshotDecision = decideQuestScoreSnapshot({
      previous_payload_hash: previous?.source_payload_hash,
      previous_transition_version: previous?.source_transition_version,
      incoming_payload_hash: prepared.source_payload_hash,
      incoming_transition_version: prepared.source_transition_version,
      incoming_authoritative: prepared.source_authoritative,
    });
    if (snapshotDecision === 'duplicate' || snapshotDecision === 'stale') {
      const projection = await this.projectionModel.findOne(
        {
          quest_id: prepared.quest_id,
          user_id: prepared.user_id,
          projection_version: prepared.projection_version,
        },
        null,
        { session },
      );
      return {
        outcome: 'duplicate',
        delta: 0,
        projection_score: Number(projection?.score ?? 0),
      };
    }
    if (
      snapshotDecision === 'version_conflict' ||
      snapshotDecision === 'ordering_ambiguous'
    ) {
      throw new Error(
        `Quest score source rejected before commit (${snapshotDecision}).`,
      );
    }
    if (
      previous?.user_id &&
      String(previous.user_id) !== String(prepared.user_id)
    ) {
      throw new Error('Quest score attribution changed before commit.');
    }

    const transition = deriveQuestScoreTransition(
      previous
        ? {
            score_active: previous.score_active,
            frozen_score: previous.frozen_score,
            epoch: previous.epoch,
            source_payload_hash: previous.source_payload_hash,
          }
        : null,
      prepared.score_active,
      prepared.score,
    );
    const eventKeyPreimage = {
      quest_id: String(prepared.quest_id),
      conversion_id: String(prepared.conversion_id),
      source_payload_hash: prepared.source_payload_hash,
      epoch: transition.epoch,
      delta: transition.delta,
    };
    const naturalEventKey = questScoreTransitionEventKey(eventKeyPreimage);
    const existingEvent = await this.eventModel.findOne(
      { event_key: naturalEventKey },
      null,
      { session },
    );
    let compensationCount = 0;
    let replayEventExists = false;
    if (existingEvent) {
      compensationCount = await this.eventModel.collection.countDocuments(
        {
          quest_id: prepared.quest_id,
          conversion_id: prepared.conversion_id,
          projection_version: prepared.projection_version,
          source_payload_hash: prepared.source_payload_hash,
          event_kind: 'operator_compensation',
        },
        { session },
      );
      if (compensationCount > 0) {
        const replayKey = questScoreTransitionEventKey(
          eventKeyPreimage,
          compensationCount,
        );
        replayEventExists = Boolean(
          await this.eventModel.findOne({ event_key: replayKey }, null, {
            session,
          }),
        );
      }
    }
    const { eventKey, replayGeneration } = resolveQuestScoreTransitionEventKey(
      eventKeyPreimage,
      {
        naturalEventExists: Boolean(existingEvent),
        compensationCount,
        replayEventExists,
      },
    );
    await this.eventModel.create(
      [
        {
          event_key: eventKey,
          quest_id: prepared.quest_id,
          conversion_id: prepared.conversion_id,
          canonical_provider_identity: prepared.canonical_provider_identity,
          user_id: prepared.user_id,
          status: prepared.status,
          classification: prepared.classification,
          reason: prepared.reason,
          frozen_score: transition.next_frozen_score,
          delta: transition.delta,
          epoch: transition.epoch,
          fx_currency: prepared.fx.currency,
          fx_rate_to_thb: prepared.fx.rate,
          fx_source: prepared.fx.source,
          fx_as_of: prepared.fx.as_of,
          source_payload_hash: prepared.source_payload_hash,
          score_input_hash: prepared.score_input_hash,
          score_conversion_at: prepared.score_conversion_at,
          observed_at: prepared.observed_at,
          projection_version: prepared.projection_version,
          ...(replayGeneration
            ? {
                event_kind: 'score_transition_replay',
                replay_generation: replayGeneration,
              }
            : {}),
        },
      ],
      { session },
    );
    const nextState = {
      canonical_provider_identity: prepared.canonical_provider_identity,
      user_id: prepared.user_id,
      projection_version: prepared.projection_version,
      status: prepared.status,
      classification: prepared.classification,
      reason: prepared.reason,
      score_active: transition.next_active,
      frozen_score: transition.next_frozen_score,
      fx_currency: prepared.fx.currency,
      fx_rate_to_thb: prepared.fx.rate,
      fx_source: prepared.fx.source,
      fx_as_of: prepared.fx.as_of,
      epoch: transition.epoch,
      merchant_id: prepared.merchant_id,
      source_payload_hash: prepared.source_payload_hash,
      ...(prepared.score_active
        ? {
            score_input_hash: prepared.score_input_hash,
            score_conversion_at: prepared.score_conversion_at,
          }
        : previous?.score_input_hash && previous.score_conversion_at
          ? {
              score_input_hash: previous.score_input_hash,
              score_conversion_at: previous.score_conversion_at,
            }
          : {}),
      last_observed_at: prepared.observed_at,
      source_transition_version:
        prepared.source_transition_version ??
        previous?.source_transition_version,
    };
    if (previous) {
      const updated = await this.stateModel.updateOne(
        {
          _id: previous._id,
          source_payload_hash: previous.source_payload_hash,
        },
        { $set: nextState },
        { session },
      );
      if (updated.matchedCount !== 1) {
        throw new Error('Quest score state CAS was lost.');
      }
    } else {
      await this.stateModel.create(
        [
          {
            quest_id: prepared.quest_id,
            conversion_id: prepared.conversion_id,
            ...nextState,
          },
        ],
        { session },
      );
    }
    const projection = await this.rebuildUserProjectionInSession(
      quest,
      prepared.user_id,
      prepared.projection_version,
      prepared.observed_at,
      session,
    );
    return {
      outcome: 'applied',
      delta: transition.delta,
      projection_score: projection.score,
    };
  }

  async refreshPointDerivedProjection(
    pointId: unknown,
    observedAt?: Date,
  ): Promise<number> {
    if (
      provisionalScoreMode() === 'off' ||
      !provisionalScoreConsumerEnabled() ||
      !Types.ObjectId.isValid(String(pointId ?? ''))
    ) {
      return 0;
    }
    const point = (await this.pointModel
      .findById(pointId)
      .lean()) as unknown as QuestPointSourceRow | null;
    const sourceAt = point ? questPointSourceTimestamp(point) : null;
    const userId = String(point?.user_id ?? '');
    if (!point || !sourceAt || !Types.ObjectId.isValid(userId)) return 0;
    const acceptedAt =
      observedAt ??
      asValidDate(point.updatedAt) ??
      asValidDate(point.createdAt) ??
      new Date();
    if (Number.isNaN(acceptedAt.getTime())) return 0;
    const allowlist = [...provisionalScoreQuestIds()].map(
      (id) => new Types.ObjectId(id),
    );
    if (allowlist.length === 0) return 0;
    // A referral award carries its quest in its ledger key; everything else is
    // still placed by date. See questRefreshCandidateFilter.
    const awardQuestId = questReferralAwardQuestId(point.idempotency_key);
    // Grace is judged at the later of the point's time and now, here and again
    // in the transaction, so a quest past its grace is never refreshed.
    const quests = await this.questModel
      .find({
        ...questRefreshCandidateFilter(allowlist, sourceAt, awardQuestId),
        'provisional_scoring.policy': TRACKED_PENDING_POLICY,
        'provisional_scoring.state': { $in: ['shadow', 'live'] },
        'provisional_scoring.arrival_grace_end_at': {
          $gt: questRefreshGraceInstant(acceptedAt, new Date()),
        },
      })
      .select('_id provisional_scoring')
      .lean();
    let refreshed = 0;
    for (const candidateQuest of quests) {
      const session = await this.projectionModel.db.startSession();
      try {
        await session.withTransaction(async () => {
          // One read, then the other (#4940). The first operation starts the
          // transaction, and two sent at once both try to: the server refuses
          // the second ("Only servers in a sharded cluster can start a new
          // transaction at the active transaction number"). This refresh then
          // failed on every replica set, and a referral or social point moved
          // the board only when a purchase rebuilt that member's row.
          const freshPoint = await this.pointModel
            .findById(pointId, null, { session })
            .lean();
          const freshQuest = await this.questModel
            .findById(candidateQuest._id, null, { session })
            .lean();
          const freshSource = freshPoint
            ? questPointSourceTimestamp(
                freshPoint as unknown as QuestPointSourceRow,
              )
            : null;
          if (!freshPoint || !freshQuest || !freshSource) return;
          const config = this.assertQuestConfig(freshQuest);
          if (
            config.state === 'frozen' ||
            String(freshPoint.user_id ?? '') !== userId ||
            !questRefreshAccepts(
              questReferralAwardQuestId(
                (freshPoint as unknown as QuestPointSourceRow).idempotency_key,
              ),
              String(freshQuest._id),
              freshSource,
              questRefreshGraceInstant(acceptedAt, new Date()),
              config,
            )
          ) {
            return;
          }
          await this.rebuildUserProjectionInSession(
            freshQuest,
            new Types.ObjectId(userId),
            config.projection_version,
            acceptedAt,
            session,
          );
          refreshed += 1;
        });
      } finally {
        await session.endSession();
      }
    }
    return refreshed;
  }

  async rebuildUserProjectionInSession(
    quest: Quest & { _id?: unknown },
    userId: Types.ObjectId,
    projectionVersion: number,
    observedAt: Date,
    session: ClientSession,
  ): Promise<QuestUserScoreProjection> {
    const config = this.assertQuestConfig(quest);
    const questId = new Types.ObjectId(String(quest._id));
    const states = await this.stateModel
      .find(
        {
          quest_id: questId,
          user_id: userId,
          projection_version: projectionVersion,
          score_active: true,
        },
        null,
        { session },
      )
      .lean();
    const conversionPoints = states.reduce(
      (sum, state) => sum + Number(state.frozen_score ?? 0),
      0,
    );
    const activeMerchantIds = [
      ...new Set(
        states
          .map((state) => Number(state.merchant_id))
          .filter(Number.isFinite),
      ),
    ].sort((left, right) => left - right);
    const merchantBonusPoints = await this.merchantBonuses(
      quest,
      activeMerchantIds,
      session,
    );
    const thresholdBonusPoints =
      conversionPoints + merchantBonusPoints >= 300 ? 50 : 0;
    const pointSources = await this.legacyPointSourceSummary(
      userId,
      questId,
      config,
      session,
    );
    const { referralPoints, socialPoints, pointSourceHighWater } = pointSources;
    const score =
      conversionPoints +
      merchantBonusPoints +
      thresholdBonusPoints +
      referralPoints +
      socialPoints;
    if (!Number.isFinite(score) || score < 0) {
      throw new Error('Quest score projection became invalid.');
    }
    const sourceHighWater = stableScorePayloadHash({
      state_hashes: states
        .map((state) => state.source_payload_hash)
        .sort((left, right) => left.localeCompare(right)),
      referral_points: referralPoints,
      social_points: socialPoints,
      point_source_high_water: pointSourceHighWater,
      merchant_bonus_points: merchantBonusPoints,
      threshold_bonus_points: thresholdBonusPoints,
    });
    return this.projectionModel.findOneAndUpdate(
      {
        quest_id: questId,
        user_id: userId,
        projection_version: projectionVersion,
      },
      {
        $set: {
          conversion_points: conversionPoints,
          merchant_bonus_points: merchantBonusPoints,
          threshold_bonus_points: thresholdBonusPoints,
          referral_points: referralPoints,
          social_points: socialPoints,
          score,
          active_merchant_ids: activeMerchantIds,
          source_high_water: sourceHighWater,
          point_source_high_water: pointSourceHighWater,
          projected_at: observedAt,
        },
        $setOnInsert: {
          quest_id: questId,
          user_id: userId,
          projection_version: projectionVersion,
        },
      },
      { upsert: true, returnDocument: 'after', session },
    );
  }

  private assertQuestConfig(
    quest: Partial<Quest> & { _id?: unknown },
  ): QuestProvisionalScoring {
    const config = quest.provisional_scoring;
    const questId = String(quest._id ?? '').toLowerCase();
    if (
      !config ||
      config.policy !== TRACKED_PENDING_POLICY ||
      !provisionalScoreQuestIds().has(questId)
    ) {
      throw new QuestProvisionalScoreQuarantineError(
        'quest_not_policy_allowlisted',
      );
    }
    if (
      !Number.isSafeInteger(config.projection_version) ||
      config.projection_version < 1 ||
      !['shadow', 'live', 'frozen'].includes(config.state) ||
      !(config.window_start_at instanceof Date) ||
      !(config.window_end_exclusive_at instanceof Date) ||
      !(config.arrival_grace_end_at instanceof Date) ||
      config.window_start_at >= config.window_end_exclusive_at ||
      config.window_end_exclusive_at >= config.arrival_grace_end_at ||
      (config.state === 'frozen') !== config.frozen_at instanceof Date ||
      resolveEconomicsEpoch(config.economics_epoch) === null
    ) {
      throw new QuestProvisionalScoreQuarantineError(
        'invalid_quest_score_window',
      );
    }
    return config;
  }

  private async merchantBonuses(
    quest: Quest,
    merchantIds: number[],
    session: ClientSession,
  ): Promise<number> {
    if (merchantIds.length === 0) return 0;
    const tasks = (quest.tasks ?? []) as QuestTask[];

    // Only merchants a stored task does not already price need an Offer. When
    // tasks cover every one of them the query is pure overhead, so skip it —
    // that also keeps the old "no fallback query when configured" property.
    const uncovered = merchantIds.filter(
      (merchantId) =>
        !tasks.some(
          (task) =>
            isPricedBrandTask(task as unknown as Record<string, unknown>) &&
            Number(task.merchant_id) === merchantId,
        ),
    );
    // Brands the operator switched off in the Quest editor. Excluded HERE, in
    // the same query the catalogue's backup rows are drawn from, so that what
    // a customer earns and what they see can never disagree.
    const hidden = normalizeHiddenBackupOfferIds(
      (quest as unknown as { hidden_backup_offer_ids?: unknown })
        .hidden_backup_offer_ids,
    );
    const offers =
      uncovered.length === 0
        ? []
        : await this.offerModel
            .find(
              {
                merchant_id: { $in: uncovered },
                extra_point: { $gt: 1 },
                disabled: { $ne: true },
                status: { $nin: ['pending_review', 'rejected'] },
                ...(hidden.length > 0 ? { _id: { $nin: hidden } } : {}),
              },
              null,
              { session },
            )
            .select('merchant_id extra_point')
            .lean();

    // Overlay, not all-or-nothing: the previous rule let a single matching
    // task suppress the Offer fallback for the user's whole basket.
    return resolveMerchantBonusPoints(
      tasks as unknown as Record<string, unknown>[],
      offers as unknown as { merchant_id: number; extra_point: number }[],
      merchantIds,
    );
  }

  async legacyPointSourceSummary(
    userId: Types.ObjectId,
    questId: Types.ObjectId,
    config: QuestProvisionalScoring,
    session: ClientSession,
  ) {
    const fields =
      '_id user_id point type action createdAt updatedAt idempotency_key';
    const [referralRows, socialRows] = await Promise.all([
      this.pointModel
        .find(
          questReferralPointSourceFilter(userId, questId.toHexString(), config),
          null,
          { session },
        )
        .select(fields)
        .lean(),
      this.pointModel
        .find(
          {
            user_id: userId,
            action: { $regex: '^reward_quest_social' },
            type: 'add',
            updatedAt: {
              $gte: config.window_start_at,
              $lt: config.window_end_exclusive_at,
            },
          },
          null,
          { session },
        )
        .select(fields)
        .lean(),
    ]);
    return summarizeQuestPointSources(
      referralRows as unknown as QuestPointSourceRow[],
      socialRows as unknown as QuestPointSourceRow[],
    );
  }
}

export function questScoreScoringConfigHash(
  config: QuestProvisionalScoring,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        policy: config.policy,
        state: config.state,
        projection_version: config.projection_version,
        window_start_at: config.window_start_at.toISOString(),
        window_end_exclusive_at: config.window_end_exclusive_at.toISOString(),
        arrival_grace_end_at: config.arrival_grace_end_at.toISOString(),
        frozen_at: config.frozen_at?.toISOString() ?? null,
      }),
    )
    .digest('hex');
}

export function resolveQuestScoreConversionAt(
  currentValue: unknown,
  previousValue?: unknown,
): Date | null {
  return asValidDate(currentValue) ?? asValidDate(previousValue);
}

function asValidDate(value: unknown): Date | null {
  const parsed = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
