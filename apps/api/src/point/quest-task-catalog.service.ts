import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, PipelineStage, Types } from 'mongoose';
import {
  HQ_ACCESS,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { assertQuestVisible } from './quest-geo-scope';

import { CASHBACK_ALLOWED_CLAUSE } from 'src/offer/cashback-allowed';
import { resolvePublicOfferLogo } from 'src/offer/offer-logo.util';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import {
  loadLinkedBrandNames,
  withCustomerOfferName,
} from 'src/offer/customer-offer-names';

import {
  QuestEconomicMutationPolicy,
  QuestMutationCapabilities,
} from './quest-economic-mutation-policy.service';
import {
  CanonicalQuestTask,
  canonicalizeStoredQuestTask,
  effectiveQuestRewardModel,
} from './quest-task.contract';
import {
  AdminQuestTaskCatalog,
  AdminQuestTaskCatalogTask,
  PublicQuestTaskCatalog,
  QUEST_TASK_CATALOG_CONTRACT_VERSION,
  QuestTaskCatalogOffer,
  QuestTaskCatalogTask,
  QuestTaskCatalogTaskSource,
} from './quest-task-catalog.contract';
import { Quest } from './schemas/quest.schema';
import {
  normalizeHiddenBackupOfferIds,
  withoutHiddenBackupOffers,
} from './quest-hidden-backup-brands';
import { activeQuestFilter, isActiveQuestRecord } from './quest-active-filter';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { questRevisionWorkflowReadiness } from './quest-revision-readiness';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import {
  DEFAULT_BRAND_POPULARITY_LIMIT,
  mostConvertingMerchantsPipeline,
  rankMerchantsByPopularity,
  type BrandPopularityRow,
} from './quest-brand-popularity';

// #3118: keeps in step with point.service.ts and SEED_OFFER_FILTER in
// quest-task-seed-from-offers.ts, which price the same set. A brand the
// partner forbids cashback on is not offered as a quest brand.
const ACTIVE_OFFER_FILTER = {
  disabled: mongoose.trusted({ $ne: true }),
  status: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
  ...CASHBACK_ALLOWED_CLAUSE,
};

// `banner`/`banner_mobile` are not rendered by the catalog — they are what
// `resolvePublicOfferLogo` needs to reject a banner duplicated into
// `logo_circle`. Drop them and a wide cover renders inside a circular tile.
// `merchant_id` is what scoring dedupes brand bonuses by, so the catalogue has
// to project it too — without it a merchant already priced by a stored task
// would render a second time as an offer fallback row.
// `brand_id` names the shop after its linked Brand (#2839, #2872). Only
// `publicOffer` leaves this module, and it never returns the link.
const CATALOG_OFFER_SELECT =
  '_id offer_name offer_name_display logo logo_circle logo_mobile logo_desktop banner banner_mobile disabled status extra_point merchant_id brand_id';
const LEGACY_CATALOG_TASK_LIMIT = 100;

/** Which shop names a catalogue read shows (#2839, #2872). */
type CatalogNames = { customerNames: boolean };
const CUSTOMER_NAMES: CatalogNames = { customerNames: true };
const STORED_NAMES: CatalogNames = { customerNames: false };

type QuestRecord = Record<string, any>;
type OfferRecord = Record<string, any>;

type ResolvedTask = QuestTaskCatalogTask & {
  source: QuestTaskCatalogTaskSource;
};

type ResolvedCatalog = {
  quest: QuestRecord | null;
  catalog_source: PublicQuestTaskCatalog['catalog_source'];
  stored_task_count: number;
  tasks: ResolvedTask[];
};

function offerObjectId(task: Record<string, any>): string | null {
  const raw = task.offer?._id ?? task.offer;
  const value =
    raw instanceof Types.ObjectId ? raw.toHexString() : String(raw ?? '');
  return Types.ObjectId.isValid(value) ? value : null;
}

function offerName(offer: OfferRecord): string {
  return (
    String(offer.offer_name_display ?? '').trim() ||
    String(offer.offer_name ?? '').trim() ||
    'GoGoCash partner'
  );
}

function publicOffer(offer: OfferRecord): QuestTaskCatalogOffer {
  const id = String(offer._id);
  const logo = resolvePublicOfferLogo(offer);
  return {
    id,
    name: offerName(offer),
    ...(logo ? { logo_uri: logo } : {}),
    ...(Types.ObjectId.isValid(id) ? { href: `/shop/${id}` } : {}),
  };
}

function taskWording(
  task: Record<string, any>,
  defaults: { en: string; th: string },
) {
  return {
    wording_en:
      String(task.wording_en ?? '').trim() ||
      String(task.wording ?? '').trim() ||
      defaults.en,
    wording_th: String(task.wording_th ?? '').trim() || defaults.th,
  };
}

function invalidCatalogTask(): never {
  throw new InternalServerErrorException({
    code: 'QUEST_TASK_CATALOG_INVALID',
    message:
      'The active Quest contains an invalid task definition. Ask an administrator to repair the Quest configuration.',
  });
}

function legacyPointsThresholdTask(sortOrder: number): ResolvedTask {
  return {
    task_key: 'legacy:points-threshold:300',
    task_kind: 'points_threshold_bonus',
    points: 50,
    sort_order: sortOrder,
    wording_en: 'Reach 300 quest points',
    wording_th: 'สะสมคะแนนเควสต์ให้ครบ 300 คะแนน',
    target: {
      kind: 'quest_points_threshold',
      threshold_points: 300,
    },
    source: 'legacy_system_rule',
  };
}

function nextSortOrder(tasks: ResolvedTask[]): number {
  return (
    tasks.reduce(
      (highest, task) => Math.max(highest, Number(task.sort_order)),
      -1,
    ) + 1
  );
}

type StoredTaskCoverage = {
  merchantIds: ReadonlySet<number>;
  offerIds: ReadonlySet<string>;
};

/**
 * What a stored task already renders a row for.
 *
 * Coverage is about PRESENCE, not price: any enabled brand task occupies its
 * brand's slot, so the matching Offer must not render a second row beside it.
 *
 * Both identities are tracked because the two layers key differently. Scoring
 * dedupes by `merchant_id`, but a canonical task points at a specific Offer by
 * `_id`, and a legacy task may carry one without the other. Matching on either
 * is what keeps the same brand from appearing twice.
 */
function storedTaskCoverage(
  storedTasks: Record<string, any>[],
): StoredTaskCoverage {
  const merchantIds = new Set<number>();
  const offerIds = new Set<string>();
  for (const task of storedTasks) {
    if (task.enabled === false) continue;
    if (task.task_type !== undefined && task.task_type !== 'brand_purchase') {
      continue;
    }
    const merchantId = Number(task.merchant_id);
    if (Number.isFinite(merchantId)) merchantIds.add(merchantId);
    const offerId = offerObjectId(task);
    if (offerId) offerIds.add(offerId);
  }
  return { merchantIds, offerIds };
}

function decodeCanonicalCatalogTask(
  questId: string,
  task: Record<string, any>,
  rewardModel: unknown,
): CanonicalQuestTask {
  const normalized = canonicalizeStoredQuestTask(questId, task, rewardModel);
  const taskKey = String(normalized.task_key ?? '').trim();
  const points = Number(normalized.points);
  const sortOrder = Number(normalized.sort_order ?? 0);
  if (
    !taskKey ||
    taskKey.length > 128 ||
    !Number.isSafeInteger(points) ||
    points < 2 ||
    points > 10_000 ||
    !Number.isSafeInteger(sortOrder) ||
    sortOrder < 0
  ) {
    return invalidCatalogTask();
  }

  const base = {
    task_key: taskKey,
    points,
    sort_order: sortOrder,
    enabled: normalized.enabled !== false,
    wording: String(normalized.wording ?? '').trim(),
    wording_en: String(
      normalized.wording_en ?? normalized.wording ?? '',
    ).trim(),
    wording_th: String(normalized.wording_th ?? '').trim(),
    notes: String(normalized.notes ?? '').trim(),
  };

  if (normalized.task_type === 'brand_purchase') {
    const offer = normalized.offer;
    const id = offerObjectId({ offer });
    const offerId = Number(normalized.offer_id);
    const merchantId = Number(normalized.merchant_id);
    const extraPoint = Number(normalized.extra_point ?? points);
    if (
      !id ||
      !Number.isSafeInteger(offerId) ||
      offerId < 1 ||
      !Number.isSafeInteger(merchantId) ||
      merchantId < 1 ||
      !Number.isSafeInteger(extraPoint) ||
      extraPoint !== points
    ) {
      return invalidCatalogTask();
    }
    return {
      ...base,
      task_type: 'brand_purchase',
      offer,
      offer_id: offerId,
      merchant_id: merchantId,
      extra_point: extraPoint,
    };
  }

  if (normalized.task_type === 'friend_referral') {
    if (
      normalized.completion_rule !== 'account_created' &&
      normalized.completion_rule !== 'first_earning_conversion'
    ) {
      return invalidCatalogTask();
    }
    return {
      ...base,
      task_type: 'friend_referral',
      completion_rule: normalized.completion_rule,
    };
  }

  if (normalized.task_type === 'spend_target') {
    const target = Number(normalized.target_thb_minor);
    if (
      normalized.spend_scope !== 'any_shop_via_ggc' ||
      !Number.isSafeInteger(target) ||
      target < 1
    ) {
      return invalidCatalogTask();
    }
    return {
      ...base,
      task_type: 'spend_target',
      spend_scope: normalized.spend_scope,
      target_thb_minor: target,
    };
  }

  if (normalized.task_type === 'partner_action') {
    // Same pattern as the DTO and the ingest path — reject anything that
    // wouldn't round-trip through the partner registry so we don't render
    // a broken task on the customer app.
    const keyPattern = /^[a-z0-9][a-z0-9_-]*$/;
    const partnerKey = String(normalized.partner_key ?? '').trim();
    const actionKey = String(normalized.action_key ?? '').trim();
    if (
      !partnerKey ||
      partnerKey.length > 64 ||
      !keyPattern.test(partnerKey) ||
      !actionKey ||
      actionKey.length > 64 ||
      !keyPattern.test(actionKey)
    ) {
      return invalidCatalogTask();
    }
    return {
      ...base,
      task_type: 'partner_action',
      partner_key: partnerKey,
      action_key: actionKey,
    };
  }

  // Exhaustiveness fence: if a new QuestTaskType is added to the union without
  // a matching branch here, TypeScript refuses to compile — silently defaulting
  // to spend_target would credit a partner-attested action as a spend target.
  const _exhaustive: never = normalized.task_type;
  void _exhaustive;
  return invalidCatalogTask();
}

@Injectable()
export class QuestTaskCatalogService {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly mutationPolicy: QuestEconomicMutationPolicy,
    private readonly revisionPreflight: QuestRevisionPreflightService,
    // Optional so any wiring that does not register the Conversion model still
    // boots; the ranking simply falls back to the previous order.
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<Conversion>,
    // #2839 (#2872): the public catalogue names a shop after its linked Brand.
    // Optional like the Conversion model: without it names are only stripped
    // of programme text. point.module.spec asserts PointModule registers it.
    @Optional()
    @InjectModel(Brand.name)
    private readonly brandModel?: Model<Brand>,
  ) {}

  /**
   * #2839 (#2872): offers as the customer catalogue shows them. The
   * `offer_name_display` becomes the linked Brand's name, else the display or
   * partner name without programme text. The admin catalogue passes
   * `customerNames: false` and keeps the stored names editors see and edit.
   */
  private async presentOffers(
    offers: OfferRecord[],
    customerNames: boolean,
  ): Promise<OfferRecord[]> {
    if (!customerNames || offers.length === 0) return offers;
    const brandNames = await loadLinkedBrandNames(this.brandModel, offers);
    return offers.map((offer) => withCustomerOfferName(offer, brandNames));
  }

  /**
   * merchant_id -> position in the popularity ranking, cached.
   *
   * The public catalogue is a hot customer path and this ranking is all-time,
   * so recomputing the aggregation per request would be pure waste. All-time
   * counts also barely move minute to minute, which is what makes a coarse TTL
   * safe here rather than merely convenient.
   */
  private popularityCache: { at: number; order: Map<number, number> } | null =
    null;

  private static readonly POPULARITY_TTL_MS = 15 * 60 * 1000;

  private async merchantPopularityOrder(): Promise<Map<number, number>> {
    const now = Date.now();
    const cached = this.popularityCache;
    if (cached && now - cached.at < QuestTaskCatalogService.POPULARITY_TTL_MS) {
      return cached.order;
    }
    if (!this.conversionModel) return new Map();

    let ranked: number[] = [];
    try {
      const rows = (await this.conversionModel
        .aggregate(
          mostConvertingMerchantsPipeline({
            limit: DEFAULT_BRAND_POPULARITY_LIMIT,
          }) as unknown as PipelineStage[],
        )
        .exec()) as BrandPopularityRow[];
      ranked = rankMerchantsByPopularity(rows ?? []);
    } catch {
      // The customer catalogue must render even if the ranking cannot be
      // computed. Falling back to the previous order shows the same brands in
      // a less useful sequence, which is strictly better than an error page.
      return new Map();
    }

    const order = new Map(ranked.map((id, index) => [id, index]));
    this.popularityCache = { at: now, order };
    return order;
  }

  async getPublicCatalog(): Promise<PublicQuestTaskCatalog> {
    const resolved = await this.resolveActiveCatalog(CUSTOMER_NAMES);
    return this.publicResponse(resolved);
  }

  /**
   * The catalogue for ONE named quest.
   *
   * `getPublicCatalog` answers "the active quest", which had a single right
   * answer while only the monthly campaign could be live. A sponsor quest runs
   * alongside it and can only be opened by id.
   *
   * The live filter is part of the LOOKUP, not a check afterwards: an
   * id-addressable public route is exactly how a draft or a closed quest leaks
   * to customers, and a filter that cannot match one is stronger than a guard
   * that has to remember to reject it.
   */
  async getPublicCatalogForQuest(id: string): Promise<PublicQuestTaskCatalog> {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }
    const now = new Date();
    const quest = (await this.questModel
      .findOne({ ...activeQuestFilter(now), _id: new Types.ObjectId(id) })
      .lean()) as QuestRecord | null;
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    return this.publicResponse(
      await this.resolveQuestCatalog(quest, true, CUSTOMER_NAMES),
    );
  }

  async getAdminCatalog(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<AdminQuestTaskCatalog> {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }
    const questQuery = this.questModel.findById(new Types.ObjectId(id));
    if (!isHqCountrySet(access.countrySet)) {
      questQuery.populate({
        path: 'tasks.offer',
        select: 'countries_iso countries',
      });
    }
    const quest = (await questQuery.lean()) as QuestRecord | null;
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    assertQuestVisible(quest, access);

    // Admin read: stored names, not the customer-facing ones (#2839).
    const resolved = await this.resolveQuestCatalog(
      quest,
      isActiveQuestRecord(quest, new Date()),
      STORED_NAMES,
    );
    const policyCapabilities = this.mutationPolicy.capabilities(quest);
    const staticRevisionWorkflow = questRevisionWorkflowReadiness(quest, {
      canCreateRevision: policyCapabilities.can_create_revision,
    });
    const shouldRunPublishPreflight =
      quest.publication_status === 'draft' &&
      staticRevisionWorkflow.workflow_enabled &&
      staticRevisionWorkflow.task_v2_enabled &&
      staticRevisionWorkflow.publish_ready;
    const publishPreflight = shouldRunPublishPreflight
      ? await this.revisionPreflight.evaluate(quest)
      : undefined;
    const revisionWorkflow = publishPreflight
      ? questRevisionWorkflowReadiness(quest, {
          canCreateRevision: policyCapabilities.can_create_revision,
          publishPreflight,
        })
      : staticRevisionWorkflow;
    const capabilities = {
      ...policyCapabilities,
      can_create_revision: revisionWorkflow.can_create_revision,
    };
    return {
      ...this.publicResponse(resolved),
      stored_task_count: resolved.stored_task_count,
      effective_task_count: resolved.tasks.length,
      capabilities,
      revision_workflow: revisionWorkflow,
      tasks: resolved.tasks.map((task) =>
        this.adminTask(
          task,
          capabilities,
          Boolean(
            (resolved.quest as { task_v2_state_frozen_at?: unknown } | null)
              ?.task_v2_state_frozen_at,
          ),
        ),
      ),
    };
  }

  private async resolveActiveCatalog(
    names: CatalogNames,
  ): Promise<ResolvedCatalog> {
    const now = new Date();
    const quest = (await this.questModel
      .findOne(activeQuestFilter(now, { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .lean()) as QuestRecord | null;
    if (!quest) {
      return {
        quest: null,
        catalog_source: 'none',
        stored_task_count: 0,
        tasks: [],
      };
    }
    return this.resolveQuestCatalog(quest, true, names);
  }

  private async resolveQuestCatalog(
    quest: QuestRecord,
    allowLegacyCompatibility: boolean,
    names: CatalogNames,
  ): Promise<ResolvedCatalog> {
    const storedTasks = Array.isArray(quest.tasks) ? quest.tasks : [];
    const hiddenBackupOfferIds = normalizeHiddenBackupOfferIds(
      quest.hidden_backup_offer_ids,
    );
    if (storedTasks.length > 0) {
      const rendersLegacyFallback =
        effectiveQuestRewardModel(quest.reward_model) === 'legacy_v1' &&
        allowLegacyCompatibility;
      // One fetch serves both the canonical tasks' offers and the uncovered
      // brands. Fetching qualifying offers first — rather than merging both
      // sets into a single $or — keeps LEGACY_CATALOG_TASK_LIMIT applied by
      // Mongo instead of pulling an unbounded catalogue back to sort locally.
      const qualifyingOffers = rendersLegacyFallback
        ? await this.qualifyingLegacyOffers(names)
        : [];
      const canonicalTasks = await this.resolveCanonicalTasks(
        quest,
        storedTasks,
        names,
        qualifyingOffers,
      );
      if (!rendersLegacyFallback) {
        return {
          quest,
          catalog_source: 'canonical',
          stored_task_count: storedTasks.length,
          tasks: canonicalTasks,
        };
      }

      // Overlay, matching `quest-merchant-bonus-overlay`: a stored task owns
      // its merchant, and every other qualifying offer still renders. The old
      // rule showed canonical tasks alone, so a brand that kept PAYING from
      // the Offer catalogue silently vanished from the app.
      // Hiding is a statement about the BACKUP set only, so it is applied
      // here and not to `qualifyingOffers` as a whole: `resolveCanonicalTasks`
      // reads that same list to resolve the operator's OWN tasks, and a stale
      // entry left behind after adopting a brand must never delete their work.
      const uncoveredBrands = this.resolveUncoveredLegacyBrandTasks(
        withoutHiddenBackupOffers(qualifyingOffers, hiddenBackupOfferIds),
        storedTaskCoverage(storedTasks),
        nextSortOrder(canonicalTasks),
      );
      const brands = [...canonicalTasks, ...uncoveredBrands];
      return {
        quest,
        catalog_source: 'canonical',
        stored_task_count: storedTasks.length,
        tasks: [...brands, legacyPointsThresholdTask(nextSortOrder(brands))],
      };
    }

    if (
      effectiveQuestRewardModel(quest.reward_model) === 'task_v2' ||
      !allowLegacyCompatibility
    ) {
      return {
        quest,
        catalog_source: 'none',
        stored_task_count: 0,
        tasks: [],
      };
    }

    return {
      quest,
      catalog_source: 'legacy_compatibility',
      stored_task_count: 0,
      tasks: await this.resolveLegacyCompatibilityTasks(
        hiddenBackupOfferIds,
        names,
      ),
    };
  }

  private async resolveCanonicalTasks(
    quest: QuestRecord,
    storedTasks: Record<string, any>[],
    names: CatalogNames,
    prefetchedOffers?: readonly OfferRecord[],
  ): Promise<ResolvedTask[]> {
    const enabled = storedTasks
      .filter((task) => task.enabled !== false)
      .map((task) => {
        return decodeCanonicalCatalogTask(
          String(quest._id),
          task,
          quest.reward_model,
        );
      })
      .sort(
        (left, right) =>
          Number(left.sort_order ?? 0) - Number(right.sort_order ?? 0) ||
          String(left.task_key).localeCompare(String(right.task_key)),
      );
    const offerIds = enabled
      .filter((task) => task.task_type === 'brand_purchase')
      .map((task) => offerObjectId(task as unknown as Record<string, any>))
      .filter((id): id is string => Boolean(id))
      .map((id) => new Types.ObjectId(id));
    // The legacy path has already fetched every qualifying offer. Reuse those
    // rather than asking again, and top up only the ids they do not cover — a
    // canonical task may point at an offer with extra_point <= 1, which never
    // appears in the qualifying set. When stored tasks point at qualifying
    // offers, which is the state seeding produces, this issues no query at all.
    const offersById = new Map(
      (prefetchedOffers ?? []).map((offer) => [String(offer._id), offer]),
    );
    const missingIds = offerIds.filter((id) => !offersById.has(String(id)));
    if (missingIds.length > 0) {
      const topUp = await this.presentOffers(
        (await this.offerModel
          .find({
            _id: mongoose.trusted({ $in: missingIds }),
            ...ACTIVE_OFFER_FILTER,
          } as any)
          .select(CATALOG_OFFER_SELECT)
          .lean()) as OfferRecord[],
        names.customerNames,
      );
      for (const offer of topUp) offersById.set(String(offer._id), offer);
    }

    return enabled.flatMap((task) => {
      const resolved = this.canonicalTask(task, offersById);
      return resolved ? [resolved] : [];
    });
  }

  private canonicalTask(
    task: CanonicalQuestTask,
    offersById: Map<string, OfferRecord>,
  ): ResolvedTask | null {
    const base = {
      task_key: task.task_key,
      task_kind: task.task_type,
      points: Number(task.points),
      sort_order: Number(task.sort_order ?? 0),
      source: 'quest_task' as const,
    };

    if (task.task_type === 'brand_purchase') {
      const id = offerObjectId(task as unknown as Record<string, any>);
      const offer = id ? offersById.get(id) : undefined;
      if (!offer) return null;
      const name = offerName(offer);
      return {
        ...base,
        ...taskWording(task, {
          en: `Make an order on ${name}`,
          th: `สั่งซื้อที่ ${name}`,
        }),
        target: { kind: 'purchase', required_purchases: 1 },
        offer: publicOffer(offer),
      };
    }

    if (task.task_type === 'friend_referral') {
      return {
        ...base,
        ...taskWording(task, {
          en: 'Invite an eligible friend',
          th: 'ชวนเพื่อนที่มีสิทธิ์เข้าร่วม',
        }),
        target: {
          kind: 'referral',
          completion_rule: task.completion_rule,
        },
      };
    }

    if (task.task_type === 'spend_target') {
      return {
        ...base,
        ...taskWording(task, {
          en: 'Reach the eligible spend target',
          th: 'ใช้จ่ายให้ถึงยอดที่กำหนด',
        }),
        target: {
          kind: 'spend_thb_minor',
          spend_scope: task.spend_scope,
          target_thb_minor: Number(task.target_thb_minor),
        },
      };
    }

    if (task.task_type === 'partner_action') {
      // Copy is deliberately neutral — the click ≠ mint distinction is the
      // partner-app deep link's job to communicate, not the task widget's.
      return {
        ...base,
        ...taskWording(task, {
          en: 'Complete the partner action',
          th: 'ทำภารกิจกับพาร์ตเนอร์ให้สำเร็จ',
        }),
        target: {
          kind: 'partner_action',
          partner_key: task.partner_key,
          action_key: task.action_key,
          required_events: 1,
        },
      };
    }

    // Exhaustiveness fence — mirrors the one in decodeCanonicalCatalogTask.
    // A new QuestTaskType without a branch here would silently fall back to
    // spend_target, mis-rendering it on the customer app.
    const _exhaustive: never = task;
    void _exhaustive;
    return null;
  }

  /** The qualifying Offer catalogue, in the order the quest screen renders it. */
  /**
   * Brands eligible to fill quest slots, most popular first.
   *
   * The eligible SET is unchanged — a paying brand (`extra_point > 1`) must
   * still appear, which is the whole reason this fallback exists ("a brand
   * that kept PAYING from the Offer catalogue silently vanished from the
   * app"). Only the ORDER changes: it used to rank by how much a brand pays
   * per order, which is willingness to pay rather than what members actually
   * shop, so a brand paying well but converting rarely could take a slot from
   * one members use constantly.
   *
   * Ranked brands come first in popularity order; anything with no recorded
   * conversions keeps its previous relative order behind them, so a brand
   * never disappears for lack of history.
   */
  private async qualifyingLegacyOffers(
    names: CatalogNames,
  ): Promise<OfferRecord[]> {
    const offers = await this.presentOffers(
      (await this.offerModel
        .find({
          extra_point: mongoose.trusted({ $gt: 1 }),
          ...ACTIVE_OFFER_FILTER,
        } as any)
        .select(CATALOG_OFFER_SELECT)
        .sort({ extra_point: -1, offer_name: 1, _id: 1 })
        .limit(LEGACY_CATALOG_TASK_LIMIT)
        .lean()) as OfferRecord[],
      names.customerNames,
    );

    const order = await this.merchantPopularityOrder();
    if (order.size === 0) return offers;

    const rankOf = (offer: OfferRecord): number => {
      const merchantId = Number(
        (offer as unknown as { merchant_id?: unknown }).merchant_id,
      );
      const rank = Number.isFinite(merchantId)
        ? order.get(merchantId)
        : undefined;
      return rank === undefined ? Number.MAX_SAFE_INTEGER : rank;
    };

    // Stable: equal ranks (including every unranked brand) keep the order the
    // database already applied, so the list does not churn between requests.
    return offers
      .map((offer, index) => ({ offer, index, rank: rankOf(offer) }))
      .sort((left, right) => left.rank - right.rank || left.index - right.index)
      .map((entry) => entry.offer);
  }

  private legacyBrandTask(offer: OfferRecord, sortOrder: number): ResolvedTask {
    const id = String(offer._id);
    const name = offerName(offer);
    return {
      task_key: `legacy:offer:${id}`,
      task_kind: 'brand_purchase',
      points: Number(offer.extra_point),
      sort_order: sortOrder,
      wording_en: `Make an order on ${name}`,
      wording_th: `สั่งซื้อที่ ${name}`,
      target: { kind: 'purchase', required_purchases: 1 },
      offer: publicOffer(offer),
      source: 'legacy_offer_fallback',
    };
  }

  /**
   * Brand rows for merchants no stored task already renders, numbered to
   * continue after the canonical rows so `sort_order` stays strictly ascending
   * across the seam.
   */
  private resolveUncoveredLegacyBrandTasks(
    offers: readonly OfferRecord[],
    coverage: StoredTaskCoverage,
    sortOffset: number,
  ): ResolvedTask[] {
    return offers
      .filter(
        (offer) =>
          !coverage.merchantIds.has(Number(offer.merchant_id)) &&
          !coverage.offerIds.has(String(offer._id)),
      )
      .map((offer, index) => this.legacyBrandTask(offer, sortOffset + index));
  }

  private async resolveLegacyCompatibilityTasks(
    hiddenBackupOfferIds: readonly string[],
    names: CatalogNames,
  ): Promise<ResolvedTask[]> {
    const offers = withoutHiddenBackupOffers(
      await this.qualifyingLegacyOffers(names),
      hiddenBackupOfferIds,
    );
    // Numbered after filtering, not before: a gap in `sort_order` renders as
    // two rows sharing a position on the customer app.
    const brandTasks = offers.map((offer, index) =>
      this.legacyBrandTask(offer, index),
    );

    return [
      ...brandTasks,
      legacyPointsThresholdTask(nextSortOrder(brandTasks)),
    ];
  }

  private publicResponse(resolved: ResolvedCatalog): PublicQuestTaskCatalog {
    return {
      contract_version: QUEST_TASK_CATALOG_CONTRACT_VERSION,
      quest_id: resolved.quest ? String(resolved.quest._id) : null,
      config_revision: resolved.quest
        ? Number(resolved.quest.config_revision ?? 0)
        : null,
      catalog_source: resolved.catalog_source,
      tasks: resolved.tasks.map(({ source: _source, ...task }) => task),
    };
  }

  private adminTask(
    task: ResolvedTask,
    capabilities: QuestMutationCapabilities,
    taskStateFrozen: boolean,
  ): AdminQuestTaskCatalogTask {
    /**
     * Mirrors `assertTaskEconomicMutationAllowed`, which is what actually
     * decides whether the write lands: an explicit task-state freeze refuses
     * first, then `can_edit_task_economics_live` clears until the earning
     * window closes — sized by #1313 so a task's offer and price can move
     * mid-flight, which is the one thing an operator genuinely needs when a
     * merchant pauses an offer mid-month.
     *
     * Advertising the strict `can_edit_task_economics` alone made this read
     * contract disagree with that write gate: a running campaign returned
     * `wording_en, wording_th, notes` only, so the admin hid the offer and
     * points controls and reported the task list as frozen. The permission
     * existed and the screen denied it, which an operator cannot tell apart
     * from a real freeze — paused offers stayed on the board earning nothing.
     */
    const canEditTaskEconomics =
      !taskStateFrozen &&
      (capabilities.can_edit_task_economics ||
        capabilities.can_edit_task_economics_live);
    const editableFields =
      task.source !== 'quest_task'
        ? []
        : [
            ...(canEditTaskEconomics
              ? ['offer', 'points', 'sort_order', 'enabled', 'target']
              : []),
            ...(capabilities.can_edit_presentation
              ? ['wording_en', 'wording_th', 'notes']
              : []),
          ];
    return {
      ...task,
      editable_fields: editableFields,
    };
  }
}
