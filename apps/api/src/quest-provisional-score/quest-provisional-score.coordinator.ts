import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Model, Types } from 'mongoose';
import { canonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import { Quest, QuestDocument } from 'src/point/schemas/quest.schema';

import {
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
  provisionalScoreQuestIds,
  stableScorePayloadHash,
  TRACKED_PENDING_POLICY,
} from './quest-provisional-score.policy';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobDocument,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseDocument,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateDocument,
} from './schemas/quest-conversion-score-state.schema';

const GAP_SCAN_LEASE_KEY = 'quest-provisional-score:gap-scan:v1';
const GAP_SCAN_LEASE_MS = 55_000;
const GAP_SCAN_LEASE_HEARTBEAT_MS = 15_000;
const GAP_SCAN_LIMIT = 500;
const GAP_SCAN_OVERLAP_MS = 2 * 60_000;

export type QuestScoreEnqueueContext = {
  authoritative?: boolean;
  transitionVersion?: number;
};

@Injectable()
export class QuestProvisionalScoreCoordinator {
  private readonly logger = new Logger(QuestProvisionalScoreCoordinator.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<QuestDocument>,
    @InjectModel(QuestProvisionalScoreJob.name)
    private readonly jobModel: Model<QuestProvisionalScoreJobDocument>,
    @InjectModel(QuestProvisionalScoreLease.name)
    private readonly leaseModel: Model<QuestProvisionalScoreLeaseDocument>,
    @InjectModel(QuestConversionScoreState.name)
    private readonly stateModel: Model<QuestConversionScoreStateDocument>,
  ) {}

  enabledForIngestion(): boolean {
    return provisionalScoreMode() !== 'off';
  }

  sourcePayloadHash(conversion: Record<string, unknown>): string {
    let address: ReturnType<typeof canonicalConversionAddress> | null = null;
    try {
      address = canonicalConversionAddress(conversion);
    } catch {
      // Keep a malformed durable conversion scannable. The worker will
      // quarantine it as invalid_provider_identity instead of allowing one
      // poison row to pin the one-minute gap scanner forever.
    }
    return stableScorePayloadHash({
      source: address?.source ?? null,
      provider_account: address?.provider_account ?? null,
      provider_conversion_id: address?.provider_conversion_id ?? null,
      conversion_id: String(conversion._id ?? ''),
      user_id: String(conversion.user_id ?? ''),
      status: String(conversion.conversion_status ?? ''),
      conversion_at: asIso(conversion.datetime_conversion),
      currency: String(conversion.currency ?? '').toUpperCase(),
      sale_amount: finiteNumber(conversion.sale_amount),
      payout: finiteNumber(conversion.payout),
      merchant_id: finiteNumber(conversion.merchant_id),
      flagged: conversion.flagged === true,
      flag_reason: String(conversion.flag_reason ?? ''),
      synthetic: conversion.quest_synthetic_reward === true,
    });
  }

  async enqueuePersistedConversion(
    incoming: Record<string, unknown>,
    observedAt?: Date,
    context: QuestScoreEnqueueContext = {},
  ): Promise<number> {
    if (!this.enabledForIngestion()) return 0;
    const address = canonicalConversionAddress(incoming);
    const legacyId = Number(
      incoming.conversion_id ?? address.provider_conversion_id,
    );
    const conversion = await this.conversionModel
      .findOne({
        $or: [
          address,
          ...(address.source === 'involve' && Number.isFinite(legacyId)
            ? [
                {
                  conversion_id: legacyId,
                  $or: [
                    { source: 'involve' },
                    { source: mongoose.trusted({ $exists: false }) },
                  ],
                },
              ]
            : []),
        ],
      })
      .lean();
    if (!conversion) return 0;
    const durableConversion = conversion as unknown as Record<string, unknown>;
    const acceptedAt =
      observedAt ?? asDate(durableConversion.updatedAt) ?? new Date();
    return this.enqueueConversionDocument(
      durableConversion,
      acceptedAt,
      context,
    );
  }

  async enqueueConversionDocument(
    conversion: Record<string, unknown>,
    observedAt = new Date(),
    context: QuestScoreEnqueueContext = {},
  ): Promise<number> {
    if (!this.enabledForIngestion()) return 0;
    const conversionId = String(conversion._id ?? '');
    const conversionAt = asDate(conversion.datetime_conversion);
    if (
      !Types.ObjectId.isValid(conversionId) ||
      Number.isNaN(observedAt.getTime())
    ) {
      return 0;
    }
    const allowlist = [...provisionalScoreQuestIds()].map(
      (id) => new Types.ObjectId(id),
    );
    if (allowlist.length === 0) return 0;
    const existingQuestIds = await this.stateModel.distinct('quest_id', {
      quest_id: mongoose.trusted({ $in: allowlist }),
      conversion_id: new Types.ObjectId(conversionId),
    });
    if (!conversionAt && existingQuestIds.length === 0) return 0;
    const scopeFilters = [
      ...(conversionAt
        ? [
            {
              'provisional_scoring.window_start_at': mongoose.trusted({
                $lte: conversionAt,
              }),
              'provisional_scoring.window_end_exclusive_at': mongoose.trusted({
                $gt: conversionAt,
              }),
            },
          ]
        : []),
      ...(existingQuestIds.length > 0
        ? [{ _id: mongoose.trusted({ $in: existingQuestIds }) }]
        : []),
    ];
    const quests = await this.questModel
      .find({
        _id: mongoose.trusted({ $in: allowlist }),
        'provisional_scoring.policy': TRACKED_PENDING_POLICY,
        'provisional_scoring.state': mongoose.trusted({
          $in: ['shadow', 'live'],
        }),
        'provisional_scoring.arrival_grace_end_at': mongoose.trusted({
          $gt: observedAt,
        }),
        $or: scopeFilters,
      })
      .select('_id provisional_scoring')
      .lean();
    if (quests.length === 0) return 0;

    const sourcePayloadHash = this.sourcePayloadHash(conversion);
    await this.jobModel.bulkWrite(
      quests.map((quest) => {
        const questId = String(quest._id);
        const jobKey = stableScorePayloadHash({
          quest_id: questId,
          conversion_id: conversionId,
          source_payload_hash: sourcePayloadHash,
          source_authoritative: context.authoritative === true,
          source_transition_version: context.transitionVersion ?? null,
        });
        return {
          updateOne: {
            filter: { job_key: jobKey },
            update: mongoose.trusted({
              $setOnInsert: {
                job_key: jobKey,
                quest_id: new Types.ObjectId(questId),
                conversion_id: new Types.ObjectId(conversionId),
                source_payload_hash: sourcePayloadHash,
                observed_at: observedAt,
                source_authoritative: context.authoritative === true,
                ...(Number.isInteger(context.transitionVersion) &&
                Number(context.transitionVersion) > 0
                  ? {
                      source_transition_version: Number(
                        context.transitionVersion,
                      ),
                    }
                  : {}),
                status: 'pending',
                attempts: 0,
                available_at: observedAt,
              },
            }),
            upsert: true,
          },
        };
      }),
      { ordered: false },
    );
    return quests.length;
  }

  @Interval('quest-provisional-score-gap-scan', 60_000)
  async scheduledGapScan(): Promise<void> {
    if (
      provisionalScoreMode() === 'off' ||
      !provisionalScoreConsumerEnabled()
    ) {
      return;
    }
    const now = new Date();
    const ownerToken = randomUUID();
    let lease: QuestProvisionalScoreLeaseDocument | null;
    try {
      lease = await this.leaseModel.findOneAndUpdate(
        {
          lease_key: GAP_SCAN_LEASE_KEY,
          $or: [
            { expires_at: mongoose.trusted({ $lte: now }) },
            { owner_token: ownerToken },
            { expires_at: mongoose.trusted({ $exists: false }) },
          ],
        },
        {
          $setOnInsert: { lease_key: GAP_SCAN_LEASE_KEY },
          $set: {
            owner_token: ownerToken,
            expires_at: new Date(now.getTime() + GAP_SCAN_LEASE_MS),
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return;
      throw error;
    }
    if (!lease || lease.owner_token !== ownerToken) return;

    let heartbeatError: Error | null = null;
    let heartbeatPromise = Promise.resolve();
    const heartbeat = setInterval(() => {
      if (heartbeatError) return;
      heartbeatPromise = heartbeatPromise
        .then(async () => {
          const heartbeatAt = new Date();
          const renewed = await this.leaseModel.updateOne(
            {
              lease_key: GAP_SCAN_LEASE_KEY,
              owner_token: ownerToken,
            },
            {
              $set: {
                expires_at: new Date(heartbeatAt.getTime() + GAP_SCAN_LEASE_MS),
              },
            },
          );
          if (renewed.matchedCount !== 1) {
            throw new Error('Quest conversion gap-scan lease was lost.');
          }
        })
        .catch((error: unknown) => {
          heartbeatError =
            error instanceof Error
              ? error
              : new Error('Quest conversion gap-scan lease renewal failed.');
        });
    }, GAP_SCAN_LEASE_HEARTBEAT_MS);
    heartbeat.unref?.();

    try {
      const from =
        lease.last_completed_at ??
        new Date(now.getTime() - GAP_SCAN_OVERLAP_MS);
      const cursorId = lease.last_completed_id;
      const cursorFilter = cursorId
        ? {
            $or: [
              { updatedAt: mongoose.trusted({ $gt: from, $lte: now }) },
              {
                updatedAt: from,
                _id: mongoose.trusted({ $gt: cursorId }),
              },
            ],
          }
        : { updatedAt: mongoose.trusted({ $gt: from, $lte: now }) };
      const conversions = await this.conversionModel
        .find(cursorFilter)
        .sort({ updatedAt: 1, _id: 1 })
        .limit(GAP_SCAN_LIMIT)
        .lean();
      let highWaterAt = now;
      let highWaterId: Types.ObjectId | undefined;
      for (const conversion of conversions) {
        if (heartbeatError) throw heartbeatError;
        const transitionVersion = Number(
          (conversion as unknown as Record<string, unknown>)
            .lifecycle_transition_version,
        );
        await this.enqueueConversionDocument(
          conversion as unknown as Record<string, unknown>,
          asDate(
            (conversion as unknown as Record<string, unknown>).updatedAt,
          ) ?? now,
          Number.isSafeInteger(transitionVersion) && transitionVersion > 0
            ? { transitionVersion }
            : {},
        );
        const updatedAt = asDate(
          (conversion as unknown as Record<string, unknown>).updatedAt,
        );
        if (updatedAt) {
          highWaterAt = updatedAt;
          highWaterId = new Types.ObjectId(String(conversion._id));
        }
      }
      await heartbeatPromise;
      if (heartbeatError) throw heartbeatError;
      const hasMore = conversions.length === GAP_SCAN_LIMIT;
      if (!hasMore) {
        // Re-scan a bounded recent overlap on the next tick. Job keys make this
        // idempotent, and the overlap closes the query/checkpoint race for a
        // conversion inserted after the query with a preassigned timestamp.
        highWaterAt = new Date(now.getTime() - GAP_SCAN_OVERLAP_MS);
        highWaterId = undefined;
      }
      clearInterval(heartbeat);
      await heartbeatPromise;
      if (heartbeatError) throw heartbeatError;
      const checkpoint = await this.leaseModel.updateOne(
        { lease_key: GAP_SCAN_LEASE_KEY, owner_token: ownerToken },
        {
          $set: {
            last_completed_at: highWaterAt,
            ...(hasMore && highWaterId
              ? { last_completed_id: highWaterId }
              : {}),
            expires_at: now,
          },
          $unset: {
            last_error_code: 1,
            ...(!hasMore ? { last_completed_id: 1 } : {}),
          },
        },
      );
      if (checkpoint.matchedCount !== 1) {
        throw new Error(
          'Quest conversion gap-scan lease was lost before checkpoint.',
        );
      }
      if (conversions.length > 0) {
        this.logger.log(
          `quest_provisional_score_gap_scan conversions=${conversions.length}`,
        );
      }
    } catch (error) {
      clearInterval(heartbeat);
      await heartbeatPromise;
      await this.leaseModel.updateOne(
        { lease_key: GAP_SCAN_LEASE_KEY, owner_token: ownerToken },
        {
          $set: {
            expires_at: now,
            last_error_code: 'conversion_gap_scan_failed',
          },
        },
      );
      throw error;
    } finally {
      clearInterval(heartbeat);
      await heartbeatPromise;
    }
  }
}

function finiteNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asDate(value: unknown): Date | null {
  const date = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(date.getTime()) ? null : date;
}

function asIso(value: unknown): string | null {
  return asDate(value)?.toISOString() ?? null;
}
