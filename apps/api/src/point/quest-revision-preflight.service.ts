import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, QueryFilter, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { PartnerRegistryService } from 'src/partner/partner-registry.service';

import {
  partnerActionPublishPreflightBlockers,
  QUEST_REVISION_NOT_DRAFT,
  QUEST_REVISION_OFFERS_UNAVAILABLE,
  QUEST_REVISION_SOURCE_STALE,
  QUEST_REVISION_WINDOW_INVALID,
  QUEST_REVISION_WINDOW_OVERLAP,
  QuestRevisionPublishPreflight,
} from './quest-revision-readiness';
import { Quest } from './schemas/quest.schema';
import { normalizeQuestType, questWindowOverlapScope } from './quest-type';

const ACTIVE_APPROVED_OFFER_FILTER = {
  disabled: mongoose.trusted({ $ne: true as const }),
  status: mongoose.trusted({
    $nin: ['pending_review', 'rejected'] as ['pending_review', 'rejected'],
  }),
} as const;

type QuestRevisionSnapshot = {
  _id?: unknown;
  publication_status?: unknown;
  revision_of?: unknown;
  revision_source_campaign_revision?: unknown;
  revision_source_config_revision?: unknown;
  start_date?: unknown;
  end_date?: unknown;
  tasks?: unknown;
  // #1060 Phase 8 — partner_action tasks require the reward distribution
  // mode + delay to be set so the ledger cannot mint before the partner's
  // own settlement window closes. Both fields already exist on the Quest
  // schema; typing them as `unknown` here keeps the preflight service's
  // shape-agnostic contract intact (see the coercers below).
  reward_distribution_mode?: unknown;
  reward_distribution_delay_days?: unknown;
};
type QuestRevisionTaskSnapshot = {
  enabled?: unknown;
  task_type?: unknown;
  offer?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  source_offer_remediation_required?: unknown;
  // #1060 Phase 8 — partner_action tasks name a partner_key/action_key pair;
  // the preflight resolves settlement_hold_hours per partner_key from the
  // registry so the "delay ≥ hold + safety" gate is checked against the same
  // source of truth the ingest path uses.
  partner_key?: unknown;
  action_key?: unknown;
};
type OfferIdentity = {
  _id?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
};

function objectId(value: unknown): Types.ObjectId | null {
  const candidate =
    value && typeof value === 'object' && '_id' in value
      ? (value as { _id?: unknown })._id
      : value;
  const normalized =
    candidate instanceof Types.ObjectId
      ? candidate.toHexString()
      : String(candidate ?? '');
  return Types.ObjectId.isValid(normalized)
    ? new Types.ObjectId(normalized)
    : null;
}

function expectedRevision(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const normalized = Number(value);
  return Number.isSafeInteger(normalized) && normalized >= 0
    ? normalized
    : null;
}

function positiveProviderId(value: unknown): number | null {
  const normalized = Number(value);
  return Number.isSafeInteger(normalized) && normalized > 0 ? normalized : null;
}

function dateValue(value: unknown): Date {
  if (value instanceof Date) return new Date(value.getTime());
  if (typeof value === 'string' || typeof value === 'number') {
    return new Date(value);
  }
  return new Date(Number.NaN);
}

function revisionValueClause(
  field: string,
  expected: number,
): Record<string, unknown> {
  return expected === 0
    ? {
        $or: [
          { [field]: 0 },
          { [field]: mongoose.trusted({ $exists: false }) },
        ],
      }
    : { [field]: expected };
}

/**
 * Evaluates whether one persisted Quest revision snapshot is publishable.
 *
 * This service deliberately returns a point-in-time receipt. It does not lock
 * the source Quest, offers, or competing campaign windows; publication still
 * needs an atomic serialization boundary before its rollout gate can be
 * enabled.
 */
@Injectable()
export class QuestRevisionPreflightService {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    // Strict injection: PartnerModule is imported by PointModule for the
    // sole purpose of resolving PartnerRegistryService here. If a future
    // composition drops the import, we WANT DI to fail loudly at boot —
    // silently defaulting to "no registry" would downgrade the
    // partner_action publish guard to a no-op on the money path.
    private readonly partnerRegistry: PartnerRegistryService,
  ) {}

  async evaluate(
    draft: QuestRevisionSnapshot,
    now = new Date(),
  ): Promise<QuestRevisionPublishPreflight> {
    const blockers: string[] = [];
    if (draft.publication_status !== 'draft') {
      blockers.push(QUEST_REVISION_NOT_DRAFT);
    }

    const start = dateValue(draft.start_date);
    const end = dateValue(draft.end_date);
    const windowIsValid =
      !Number.isNaN(now.getTime()) &&
      !Number.isNaN(start.getTime()) &&
      !Number.isNaN(end.getTime()) &&
      start > now &&
      end > start;
    if (!windowIsValid) {
      blockers.push(QUEST_REVISION_WINDOW_INVALID);
    }

    const sourceId = objectId(draft.revision_of);
    const expectedCampaignRevision = expectedRevision(
      draft.revision_source_campaign_revision,
    );
    const expectedConfigRevision = expectedRevision(
      draft.revision_source_config_revision,
    );

    const sourceLookup =
      sourceId &&
      expectedCampaignRevision !== null &&
      expectedConfigRevision !== null
        ? this.questModel.exists({
            _id: sourceId,
            publication_status: mongoose.trusted({ $ne: 'draft' }),
            $and: [
              revisionValueClause(
                'campaign_revision',
                expectedCampaignRevision,
              ),
              revisionValueClause('config_revision', expectedConfigRevision),
            ],
          })
        : Promise.resolve(null);

    const taskSnapshots = Array.isArray(draft.tasks)
      ? draft.tasks.filter(
          (task): task is QuestRevisionTaskSnapshot =>
            Boolean(task) && typeof task === 'object',
        )
      : [];
    const hasSourceOfferRemediation = taskSnapshots.some(
      (task) => task.source_offer_remediation_required === true,
    );
    const enabledBrandTasks = taskSnapshots.filter(
      (task) => task.enabled !== false && task.task_type === 'brand_purchase',
    );
    const brandOfferIds = new Map<string, Types.ObjectId>();
    let hasInvalidBrandOffer = false;
    for (const task of enabledBrandTasks) {
      const id = objectId(task.offer);
      if (!id) {
        hasInvalidBrandOffer = true;
        continue;
      }
      brandOfferIds.set(id.toHexString(), id);
    }

    const requestedOfferIds = [...brandOfferIds.values()];
    const offerLookup =
      requestedOfferIds.length > 0
        ? this.findActiveApprovedOffers(requestedOfferIds)
        : Promise.resolve([]);

    const draftId = objectId(draft._id);
    // Same narrowing as the create and revision paths: a sponsor quest may
    // cover the same dates as the monthly campaign on purpose, so its scope is
    // null and the lookup is skipped entirely.
    const overlapScope = questWindowOverlapScope(
      normalizeQuestType((draft as { quest_type?: unknown }).quest_type),
    );
    const overlapLookup =
      windowIsValid && overlapScope
        ? this.questModel.exists({
            ...overlapScope,
            ...(draftId ? { _id: mongoose.trusted({ $ne: draftId }) } : {}),
            publication_status: mongoose.trusted({ $ne: 'draft' }),
            start_date: mongoose.trusted({ $lte: end }),
            end_date: mongoose.trusted({ $gte: start }),
          })
        : Promise.resolve(null);

    const [source, activeOffers, overlap] = await Promise.all([
      sourceLookup,
      offerLookup,
      overlapLookup,
    ]);

    if (!source) {
      blockers.push(QUEST_REVISION_SOURCE_STALE);
    }

    const activeOffersById = new Map(
      activeOffers.flatMap((offer) => {
        const id = objectId(offer._id)?.toHexString();
        return id ? [[id, offer] as const] : [];
      }),
    );
    const providerIdentityMismatch = enabledBrandTasks.some((task) => {
      const id = objectId(task.offer)?.toHexString();
      const offer = id ? activeOffersById.get(id) : undefined;
      const taskOfferId = positiveProviderId(task.offer_id);
      const taskMerchantId = positiveProviderId(task.merchant_id);
      const offerId = positiveProviderId(offer?.offer_id);
      const merchantId = positiveProviderId(offer?.merchant_id);
      return (
        !offer ||
        taskOfferId === null ||
        taskMerchantId === null ||
        offerId === null ||
        merchantId === null ||
        taskOfferId !== offerId ||
        taskMerchantId !== merchantId
      );
    });
    if (
      hasSourceOfferRemediation ||
      hasInvalidBrandOffer ||
      activeOffersById.size !== requestedOfferIds.length ||
      requestedOfferIds.some((id) => !activeOffersById.has(id.toHexString())) ||
      providerIdentityMismatch
    ) {
      blockers.push(QUEST_REVISION_OFFERS_UNAVAILABLE);
    }

    if (overlap) {
      blockers.push(QUEST_REVISION_WINDOW_OVERLAP);
    }

    // #1060 Phase 8 — partner_action distribution guard. Only fires when the
    // draft actually contains an enabled partner_action task; otherwise the
    // registry lookup is a no-op. Resolving settlement holds through
    // PartnerRegistryService (not a snapshot on the task) keeps the money
    // path honest: a partner tightening or loosening its clearing window is
    // reflected in preflight WITHOUT the admin needing to re-open the draft.
    const enabledPartnerTasks = taskSnapshots.filter(
      (task) => task.enabled !== false && task.task_type === 'partner_action',
    );
    if (enabledPartnerTasks.length > 0) {
      const holdMap =
        await this.resolvePartnerSettlementHoldHours(enabledPartnerTasks);
      blockers.push(
        ...partnerActionPublishPreflightBlockers({
          tasks: taskSnapshots as Array<Record<string, unknown>>,
          rewardDistributionMode: draft.reward_distribution_mode,
          rewardDistributionDelayDays: draft.reward_distribution_delay_days,
          settlementHoldHoursByPartnerKey: holdMap,
        }),
      );
    }

    return {
      checked: true,
      blockers: [...new Set(blockers)],
    };
  }

  /**
   * Build the partner_key → settlement_hold_hours map the preflight helper
   * needs. Reads from the same PartnerRegistryService the ingest path uses
   * so a partner cannot pass preflight against one settlement window then
   * ingest under another. When the registry is not wired (unit-test setups
   * that construct the preflight without PartnerModule), or a partner_key
   * cannot be resolved, we leave the key OUT of the map so the helper's
   * QUEST_REVISION_PARTNER_UNKNOWN blocker fires and publish is refused —
   * we never downgrade silently to zero.
   */
  private async resolvePartnerSettlementHoldHours(
    partnerActionTasks: QuestRevisionTaskSnapshot[],
  ): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    const uniqueKeys = new Set<string>();
    for (const task of partnerActionTasks) {
      const key = String(task.partner_key ?? '')
        .trim()
        .toLowerCase();
      if (key) uniqueKeys.add(key);
    }
    for (const partnerKey of uniqueKeys) {
      try {
        const config = await this.partnerRegistry.getByKey(partnerKey);
        if (!config) continue;
        // Only the actions actually named by the draft's tasks matter. A
        // partner may declare many actions with different holds; taking the
        // max across ALL of them would over-constrain unrelated tasks. We
        // key by (partner_key, action_key) via a max over the referenced
        // action_keys instead.
        const referencedActionKeys = new Set<string>();
        for (const task of partnerActionTasks) {
          const partnerOnTask = String(task.partner_key ?? '')
            .trim()
            .toLowerCase();
          if (partnerOnTask !== partnerKey) continue;
          const actionKey = String(task.action_key ?? '')
            .trim()
            .toLowerCase();
          if (actionKey) referencedActionKeys.add(actionKey);
        }
        let maxHold = 0;
        let anyReferenced = false;
        for (const action of config.actions ?? []) {
          const actionKey = String(action.action_key ?? '')
            .trim()
            .toLowerCase();
          if (!referencedActionKeys.has(actionKey)) continue;
          anyReferenced = true;
          const hold = Number(action.settlement_hold_hours ?? 0);
          if (Number.isFinite(hold) && hold > maxHold) {
            maxHold = hold;
          }
        }
        // Only publish a hold entry if we actually resolved at least one of
        // the referenced action_keys — otherwise QUEST_REVISION_PARTNER_UNKNOWN
        // stays hot for a "partner exists but action_key is unknown" typo.
        if (anyReferenced) {
          map.set(partnerKey, maxHold);
        }
      } catch {
        // Registry lookup failure for THIS partner leaves it out of the map;
        // the helper's UNKNOWN branch fires and publish is refused.
      }
    }
    return map;
  }

  private async findActiveApprovedOffers(
    offerIds: Types.ObjectId[],
  ): Promise<OfferIdentity[]> {
    const filter: QueryFilter<Offer> = {
      _id: mongoose.trusted({ $in: offerIds }),
      ...ACTIVE_APPROVED_OFFER_FILTER,
    };
    return (await this.offerModel
      .find(filter)
      .select('_id offer_id merchant_id')
      .lean()) as OfferIdentity[];
  }
}
