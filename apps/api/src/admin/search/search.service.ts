import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { isValidObjectId, type Model } from 'mongoose';
import type {
  AdminV2SearchRuleClash,
  AdminV2SearchRuleClashCheckResponse,
  AdminV2SearchRuleClashDraftWinner,
  AdminV2SearchRuleClashPeer,
  AdminV2SearchRuleTreatment,
} from '@gogocash/contracts';
import { requireObjectId } from 'src/common/mongo-query';
import { FeaturedSearchTerm } from './schemas/featured-term.schema';
import { SearchBoostRule } from './schemas/boost-rule.schema';
import { SearchBlacklist } from './schemas/blacklist.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  assertCanMutateGlobal,
  assertOfferWritable,
  isHqCountrySet,
  offerIsReadable,
  tokensFromOffer,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import {
  normalizeSearchRuleKeywords,
  type SearchRuleTreatment,
} from './search-rule.contract';
import {
  CreateSearchRuleDto,
  SearchRuleClashCheckDto,
  UpdateSearchRuleDto,
} from './dto/search.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  diffActivityFields,
  summarizeActivityChanges,
} from '../activity/admin-activity-changes';

function treatmentRank(treatment: AdminV2SearchRuleTreatment): number {
  if (treatment === 'blocked') return 3;
  if (treatment === 'pinned') return 2;
  return 1;
}

/** Positive when `a` beats `b` for a shared keyword (contract order). */
function peerWins(
  a: Pick<AdminV2SearchRuleClashPeer, 'treatment' | 'weight' | 'created_at'>,
  b: Pick<AdminV2SearchRuleClashPeer, 'treatment' | 'weight' | 'created_at'>,
): number {
  const rank = treatmentRank(a.treatment) - treatmentRank(b.treatment);
  if (rank !== 0) return rank;
  const weightA = a.weight ?? 0;
  const weightB = b.weight ?? 0;
  if (weightA !== weightB) return weightA - weightB;
  // Older first when tied.
  return b.created_at.localeCompare(a.created_at);
}

function clashWeight(
  treatment: AdminV2SearchRuleTreatment,
  weight: number | undefined,
  boostWeight: number | undefined,
): number | null {
  if (treatment === 'blocked') return null;
  if (weight !== undefined) return Number(weight);
  if (boostWeight !== undefined) return Number(boostWeight);
  return 1;
}

function toIsoCreatedAt(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) return value;
  return new Date(0).toISOString();
}

const SEARCH_RULE_AUDIT_FIELDS = [
  'offer_id',
  'treatment',
  'keywords',
  'weight',
  'is_active',
] as const;

const FEATURED_TERM_AUDIT_FIELDS = ['term', 'sort_order', 'is_active'] as const;

const BLACKLIST_AUDIT_FIELDS = ['term', 'reason'] as const;

function searchRuleAuditRow(row: Record<string, unknown>) {
  return Object.fromEntries(
    SEARCH_RULE_AUDIT_FIELDS.map((field) => [field, row[field]]),
  );
}

function featuredTermAuditRow(row: Record<string, unknown>) {
  return Object.fromEntries(
    FEATURED_TERM_AUDIT_FIELDS.map((field) => [field, row[field]]),
  );
}

function blacklistAuditRow(row: Record<string, unknown>) {
  return Object.fromEntries(
    BLACKLIST_AUDIT_FIELDS.map((field) => [field, row[field]]),
  );
}

@Injectable()
export class SearchService {
  constructor(
    @InjectModel(FeaturedSearchTerm.name)
    private readonly featuredModel: Model<FeaturedSearchTerm>,
    @InjectModel(SearchBoostRule.name)
    private readonly boostModel: Model<SearchBoostRule>,
    @InjectModel(SearchBlacklist.name)
    private readonly blacklistModel: Model<SearchBlacklist>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    private readonly adminActivity: AdminActivityService,
  ) {}

  private async assertOfferAccess(
    offerId: string | undefined,
    access: AdminGeoAccess,
  ) {
    if (isHqCountrySet(access.countrySet)) return;
    if (!offerId || !isValidObjectId(offerId)) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const offer = await this.offerModel
      .findById(offerId)
      .select('countries_iso countries')
      .lean();
    if (!offer) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    assertOfferWritable(tokensFromOffer(offer), access);
  }

  private async assertExistingRuleOffer(
    id: string,
    access: AdminGeoAccess,
    nextOfferId?: string,
  ) {
    if (isHqCountrySet(access.countrySet)) return;
    const offerId =
      nextOfferId ??
      String(
        (
          await this.boostModel
            .findById(requireObjectId(id, 'search rule id'))
            .select('offer_id')
            .lean()
        )?.offer_id ?? '',
      );
    await this.assertOfferAccess(offerId, access);
  }

  // ── Persistent, offer-targeted rules ──
  async getRules(access: AdminGeoAccess = HQ_ACCESS) {
    const rows = await this.boostModel
      .find()
      .sort({ updatedAt: -1, createdAt: -1 })
      .lean();
    const offerIds = [
      ...new Set(rows.map((row) => String(row.offer_id)).filter(Boolean)),
    ];
    const objectIdOfferIds = offerIds.filter((id) => isValidObjectId(id));
    const offers = objectIdOfferIds.length
      ? await this.offerModel
          .find({ _id: mongoose.trusted({ $in: objectIdOfferIds }) })
          .select('offer_name offer_name_display countries_iso countries')
          .lean()
      : [];
    const visibleOfferIds = isHqCountrySet(access.countrySet)
      ? null
      : new Set(
          offers
            .filter((offer) =>
              offerIsReadable(tokensFromOffer(offer), access.countrySet),
            )
            .map((offer) => String(offer._id)),
        );
    const offerNames = new Map(
      offers.map((offer) => [
        String(offer._id),
        offer.offer_name_display?.trim() || offer.offer_name,
      ]),
    );

    return {
      data: rows
        .filter((row) =>
          visibleOfferIds ? visibleOfferIds.has(String(row.offer_id)) : true,
        )
        .map((row) => {
          const legacyWeight = Number(row.boost_weight ?? 1);
          const treatment = (row.treatment ?? 'boost') as SearchRuleTreatment;
          return {
            id: String(row._id),
            offer_id: String(row.offer_id),
            offer_name: offerNames.get(String(row.offer_id)),
            treatment,
            keywords: normalizeSearchRuleKeywords(row.keywords),
            weight:
              treatment === 'boost'
                ? row.weight !== undefined
                  ? Number(row.weight)
                  : legacyWeight
                : undefined,
            is_active: row.is_active !== false,
            createdAt: (row as { createdAt?: Date }).createdAt,
            updatedAt: (row as { updatedAt?: Date }).updatedAt,
          };
        }),
    };
  }

  async createRule(
    data: CreateSearchRuleDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    await this.assertOfferAccess(data.offer_id, access);
    const keywords = normalizeSearchRuleKeywords(data.keywords);
    const created = await this.boostModel.create({
      offer_id: data.offer_id,
      treatment: data.treatment,
      keywords,
      ...(data.weight !== undefined ? { weight: data.weight } : {}),
      ...(data.treatment === 'boost' ? { boost_weight: data.weight ?? 1 } : {}),
      is_active: data.is_active ?? true,
    });
    if (actor?.id) {
      const after = searchRuleAuditRow(
        created.toObject() as unknown as Record<string, unknown>,
      );
      const changes = diffActivityFields(
        Object.fromEntries(
          SEARCH_RULE_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        after,
        SEARCH_RULE_AUDIT_FIELDS,
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_rule.created',
        entity_type: 'search_rule',
        entity_id: String(created._id),
        summary: summarizeActivityChanges(changes),
        metadata: { changes },
      });
    }
    const clashes = (
      await this.checkRuleClash(
        {
          offer_id: data.offer_id,
          treatment: data.treatment,
          keywords,
          weight: data.weight,
          rule_id: String(created._id),
        },
        access,
      )
    ).clashes;
    const plain =
      typeof (created as { toObject?: () => Record<string, unknown> })
        .toObject === 'function'
        ? (created as { toObject: () => Record<string, unknown> }).toObject()
        : { ...(created as object) };
    return { ...plain, clashes };
  }

  async updateRule(
    id: string,
    data: UpdateSearchRuleDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    await this.assertExistingRuleOffer(id, access, data.offer_id);
    const ruleId = requireObjectId(id, 'search rule id');
    const before = await this.boostModel.findById(ruleId).lean().exec();
    const patch: Partial<SearchBoostRule> = {};
    if (data.offer_id !== undefined) patch.offer_id = data.offer_id;
    if (data.treatment !== undefined) patch.treatment = data.treatment;
    if (data.keywords !== undefined) {
      patch.keywords = normalizeSearchRuleKeywords(data.keywords);
    }
    if (data.weight !== undefined) {
      patch.weight = data.weight;
      patch.boost_weight = data.weight;
    }
    if (data.is_active !== undefined) patch.is_active = data.is_active;
    const updated = await this.boostModel.findByIdAndUpdate(
      ruleId,
      { $set: patch },
      { returnDocument: 'after' },
    );
    if (actor?.id && before && updated) {
      const changes = diffActivityFields(
        searchRuleAuditRow(before as unknown as Record<string, unknown>),
        searchRuleAuditRow(
          updated.toObject() as unknown as Record<string, unknown>,
        ),
        Object.keys(patch),
      );
      if (changes.length > 0) {
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'search_rule.updated',
          entity_type: 'search_rule',
          entity_id: id,
          summary: summarizeActivityChanges(changes),
          metadata: { changes },
        });
      }
    }
    if (!updated) return updated;
    const row = updated.toObject() as unknown as Record<string, unknown>;
    const treatment = (row.treatment ?? 'boost') as SearchRuleTreatment;
    const clashes = (
      await this.checkRuleClash(
        {
          offer_id: String(row.offer_id ?? data.offer_id ?? ''),
          treatment,
          keywords: normalizeSearchRuleKeywords(
            row.keywords as string[] | undefined,
          ),
          weight:
            typeof row.weight === 'number'
              ? row.weight
              : typeof row.boost_weight === 'number'
                ? row.boost_weight
                : undefined,
          rule_id: id,
        },
        access,
      )
    ).clashes;
    return { ...row, clashes };
  }

  /**
   * #4216 — dry-run: every other active rule that shares a keyword, and who
   * members see for that word (blocked > pinned > boost; higher weight; older).
   */
  async checkRuleClash(
    data: SearchRuleClashCheckDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<AdminV2SearchRuleClashCheckResponse> {
    await this.assertOfferAccess(data.offer_id, access);
    const keywords = normalizeSearchRuleKeywords(data.keywords);
    if (keywords.length === 0) return { clashes: [] };

    const excludeId = data.rule_id?.trim() ?? '';
    const rows = await this.boostModel
      .find({ is_active: mongoose.trusted({ $ne: false }) })
      .lean();
    const peers = rows.filter(
      (row) => row.is_active !== false && String(row._id) !== excludeId,
    );

    const offerIds = [
      ...new Set(
        [data.offer_id, ...peers.map((row) => String(row.offer_id))].filter(
          Boolean,
        ),
      ),
    ];
    const objectIdOfferIds = offerIds.filter((id) => isValidObjectId(id));
    const offers = objectIdOfferIds.length
      ? await this.offerModel
          .find({ _id: mongoose.trusted({ $in: objectIdOfferIds }) })
          .select('offer_name offer_name_display')
          .lean()
      : [];
    const offerNames = new Map(
      offers.map((offer) => [
        String(offer._id),
        offer.offer_name_display?.trim() || offer.offer_name || '',
      ]),
    );

    const draftTreatment = data.treatment as AdminV2SearchRuleTreatment;
    const draftWeight = clashWeight(draftTreatment, data.weight, data.weight);
    // Far-future so a draft loses age ties (older stored rule wins).
    const draftPeer: AdminV2SearchRuleClashPeer = {
      id: excludeId || 'draft',
      offer_id: data.offer_id,
      offer_name: offerNames.get(data.offer_id) ?? '',
      treatment: draftTreatment,
      weight: draftWeight,
      created_at: '9999-12-31T00:00:00.000Z',
    };

    const peerByKeyword = (keyword: string): AdminV2SearchRuleClashPeer[] =>
      peers
        .filter((row) =>
          normalizeSearchRuleKeywords(row.keywords).includes(keyword),
        )
        .map((row) => {
          const treatment = (row.treatment ??
            'boost') as AdminV2SearchRuleTreatment;
          return {
            id: String(row._id),
            offer_id: String(row.offer_id),
            offer_name: offerNames.get(String(row.offer_id)) ?? '',
            treatment,
            weight: clashWeight(
              treatment,
              row.weight !== undefined ? Number(row.weight) : undefined,
              row.boost_weight !== undefined
                ? Number(row.boost_weight)
                : undefined,
            ),
            created_at: toIsoCreatedAt((row as { createdAt?: Date }).createdAt),
          };
        });

    const clashes: AdminV2SearchRuleClash[] = [];
    for (const keyword of keywords) {
      const others = peerByKeyword(keyword);
      if (others.length === 0) continue;
      const ranked = [...others].sort((a, b) => peerWins(b, a));
      const bestOther = ranked[0]!;
      const draftWins = peerWins(draftPeer, bestOther) > 0;
      const winner:
        AdminV2SearchRuleClashPeer | AdminV2SearchRuleClashDraftWinner =
        draftWins
          ? {
              id: null,
              offer_id: data.offer_id,
              offer_name: draftPeer.offer_name,
              treatment: draftTreatment,
              weight: draftWeight,
              created_at: null,
            }
          : bestOther;
      clashes.push({
        keyword,
        draft_wins: draftWins,
        winner,
        others: ranked,
      });
    }

    return { clashes };
  }

  async deleteRule(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    await this.assertExistingRuleOffer(id, access);
    const ruleId = requireObjectId(id, 'search rule id');
    const before = await this.boostModel.findById(ruleId).lean().exec();
    await this.boostModel.findByIdAndDelete(ruleId);
    if (actor?.id && before) {
      const changes = diffActivityFields(
        searchRuleAuditRow(before as unknown as Record<string, unknown>),
        Object.fromEntries(
          SEARCH_RULE_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        SEARCH_RULE_AUDIT_FIELDS,
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_rule.deleted',
        entity_type: 'search_rule',
        entity_id: id,
        summary: summarizeActivityChanges(changes),
        metadata: { changes },
      });
    }
    return { success: true };
  }

  // ── Featured Terms ──
  async getFeaturedTerms() {
    return {
      data: await this.featuredModel.find().sort({ sort_order: 1 }).lean(),
    };
  }

  async createFeaturedTerm(
    data: Partial<FeaturedSearchTerm>,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const created = await this.featuredModel.create(data);
    if (actor?.id) {
      const after = featuredTermAuditRow(
        created.toObject() as unknown as Record<string, unknown>,
      );
      const changes = diffActivityFields(
        Object.fromEntries(
          FEATURED_TERM_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        after,
        FEATURED_TERM_AUDIT_FIELDS,
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_featured_term.created',
        entity_type: 'search_featured_term',
        entity_id: String(created._id),
        summary: summarizeActivityChanges(changes),
        metadata: { changes },
      });
    }
    return created;
  }

  async updateFeaturedTerm(
    id: string,
    data: Partial<FeaturedSearchTerm>,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const termId = requireObjectId(id, 'featured term id');
    const before = await this.featuredModel.findById(termId).lean().exec();
    const patch: Partial<FeaturedSearchTerm> = {};
    if (data.term !== undefined) patch.term = data.term;
    if (data.sort_order !== undefined) patch.sort_order = data.sort_order;
    if (data.is_active !== undefined) patch.is_active = data.is_active;
    const updated = await this.featuredModel.findByIdAndUpdate(
      termId,
      { $set: patch },
      { returnDocument: 'after' },
    );
    if (actor?.id && before && updated) {
      const changes = diffActivityFields(
        featuredTermAuditRow(before as unknown as Record<string, unknown>),
        featuredTermAuditRow(
          updated.toObject() as unknown as Record<string, unknown>,
        ),
        Object.keys(patch),
      );
      if (changes.length > 0) {
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'search_featured_term.updated',
          entity_type: 'search_featured_term',
          entity_id: id,
          summary: summarizeActivityChanges(changes),
          metadata: { changes },
        });
      }
    }
    return updated;
  }

  async deleteFeaturedTerm(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const termId = requireObjectId(id, 'featured term id');
    const before = await this.featuredModel.findById(termId).lean().exec();
    await this.featuredModel.findByIdAndDelete(termId);
    if (actor?.id && before) {
      const changes = diffActivityFields(
        featuredTermAuditRow(before as unknown as Record<string, unknown>),
        Object.fromEntries(
          FEATURED_TERM_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        FEATURED_TERM_AUDIT_FIELDS,
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_featured_term.deleted',
        entity_type: 'search_featured_term',
        entity_id: id,
        summary: summarizeActivityChanges(changes),
        metadata: { changes },
      });
    }
    return { success: true };
  }

  async reorderFeaturedTerms(
    order: string[],
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const ops = order.map((id, i) => ({
      updateOne: {
        filter: { _id: requireObjectId(id, 'featured term id') },
        update: mongoose.trusted({ $set: { sort_order: i } }),
      },
    }));
    await this.featuredModel.bulkWrite(ops);
    if (actor?.id) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_featured_term.reordered',
        entity_type: 'search_featured_term',
        entity_id: 'featured-terms',
        summary: `Reordered ${order.length} featured search terms`,
        metadata: { changes: [{ field: 'order', from: null, to: order }] },
      });
    }
    return { success: true };
  }

  // ── Boost Rules ──
  async getBoostRules(access: AdminGeoAccess = HQ_ACCESS) {
    const rows = await this.boostModel
      .find({
        $or: [
          { treatment: 'boost' },
          { treatment: mongoose.trusted({ $exists: false }) },
        ],
      })
      .sort({ boost_weight: -1 })
      .lean();
    if (isHqCountrySet(access.countrySet)) {
      return { data: rows };
    }
    const offerIds = [
      ...new Set(rows.map((row) => String(row.offer_id)).filter(Boolean)),
    ].filter((id) => isValidObjectId(id));
    const offers = offerIds.length
      ? await this.offerModel
          .find({ _id: mongoose.trusted({ $in: offerIds }) })
          .select('countries_iso countries')
          .lean()
      : [];
    const visibleOfferIds = new Set(
      offers
        .filter((offer) =>
          offerIsReadable(tokensFromOffer(offer), access.countrySet),
        )
        .map((offer) => String(offer._id)),
    );
    return {
      data: rows.filter((row) => visibleOfferIds.has(String(row.offer_id))),
    };
  }

  async createBoostRule(
    data: Partial<SearchBoostRule>,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    await this.assertOfferAccess(
      data.offer_id ? String(data.offer_id) : undefined,
      access,
    );
    return this.boostModel.create({
      ...data,
      treatment: 'boost',
      weight: data.boost_weight,
    });
  }

  async updateBoostRule(
    id: string,
    data: Partial<SearchBoostRule>,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    await this.assertExistingRuleOffer(
      id,
      access,
      data.offer_id ? String(data.offer_id) : undefined,
    );
    const patch: Partial<SearchBoostRule> = {};
    if (data.offer_id !== undefined) patch.offer_id = data.offer_id;
    if (data.boost_weight !== undefined) patch.boost_weight = data.boost_weight;
    if (data.boost_weight !== undefined) patch.weight = data.boost_weight;
    if (data.reason !== undefined) patch.reason = data.reason;
    if (data.is_active !== undefined) patch.is_active = data.is_active;
    return this.boostModel.findByIdAndUpdate(
      requireObjectId(id, 'boost rule id'),
      { $set: patch },
      { returnDocument: 'after' },
    );
  }

  async deleteBoostRule(id: string, access: AdminGeoAccess = HQ_ACCESS) {
    await this.assertExistingRuleOffer(id, access);
    await this.boostModel.findByIdAndDelete(
      requireObjectId(id, 'boost rule id'),
    );
    return { success: true };
  }

  // ── Blacklist ──
  async getBlacklist() {
    return {
      data: await this.blacklistModel.find().sort({ createdAt: -1 }).lean(),
    };
  }

  async createBlacklistEntry(
    data: { term: string; reason?: string },
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const created = await this.blacklistModel.create(data);
    if (actor?.id) {
      const after = blacklistAuditRow(
        created.toObject() as unknown as Record<string, unknown>,
      );
      const changes = diffActivityFields(
        Object.fromEntries(
          BLACKLIST_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        after,
        BLACKLIST_AUDIT_FIELDS,
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_blacklist.created',
        entity_type: 'search_blacklist',
        entity_id: String(created._id),
        summary: summarizeActivityChanges(changes),
        metadata: { changes },
      });
    }
    return created;
  }

  async deleteBlacklistEntry(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const entryId = requireObjectId(id, 'blacklist id');
    const before = await this.blacklistModel.findById(entryId).lean().exec();
    await this.blacklistModel.findByIdAndDelete(entryId);
    if (actor?.id && before) {
      const changes = diffActivityFields(
        blacklistAuditRow(before as unknown as Record<string, unknown>),
        Object.fromEntries(
          BLACKLIST_AUDIT_FIELDS.map((field) => [field, null]),
        ),
        BLACKLIST_AUDIT_FIELDS,
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_blacklist.deleted',
        entity_type: 'search_blacklist',
        entity_id: id,
        summary: summarizeActivityChanges(changes),
        metadata: { changes },
      });
    }
    return { success: true };
  }

  async bulkImportBlacklist(
    keywords: string[],
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    assertCanMutateGlobal(access);
    const ops = keywords.map((term) => ({
      updateOne: {
        filter: { term },
        update: mongoose.trusted({
          $setOnInsert: { term, reason: 'bulk import' },
        }),
        upsert: true,
      },
    }));
    const result = await this.blacklistModel.bulkWrite(ops);
    if (actor?.id && result.upsertedCount > 0) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'search_blacklist.imported',
        entity_type: 'search_blacklist',
        entity_id: 'blacklist',
        summary: `Imported ${result.upsertedCount} blacklist terms`,
        metadata: {
          changes: [
            {
              field: 'imported_count',
              from: null,
              to: result.upsertedCount,
            },
          ],
        },
      });
    }
    return { imported: result.upsertedCount, existing: result.modifiedCount };
  }
}
