import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, type Model } from 'mongoose';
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
import { CreateSearchRuleDto, UpdateSearchRuleDto } from './dto/search.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  diffActivityFields,
  summarizeActivityChanges,
} from '../activity/admin-activity-changes';

const SEARCH_RULE_AUDIT_FIELDS = [
  'offer_id',
  'treatment',
  'keywords',
  'weight',
  'is_active',
] as const;

function searchRuleAuditRow(row: Record<string, unknown>) {
  return Object.fromEntries(
    SEARCH_RULE_AUDIT_FIELDS.map((field) => [field, row[field]]),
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
          .find({ _id: { $in: objectIdOfferIds } })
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
    const created = await this.boostModel.create({
      offer_id: data.offer_id,
      treatment: data.treatment,
      keywords: normalizeSearchRuleKeywords(data.keywords),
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
    return created;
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
    return updated;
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
  ) {
    assertCanMutateGlobal(access);
    return this.featuredModel.create(data);
  }

  async updateFeaturedTerm(
    id: string,
    data: Partial<FeaturedSearchTerm>,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertCanMutateGlobal(access);
    const patch: Partial<FeaturedSearchTerm> = {};
    if (data.term !== undefined) patch.term = data.term;
    if (data.sort_order !== undefined) patch.sort_order = data.sort_order;
    if (data.is_active !== undefined) patch.is_active = data.is_active;
    return this.featuredModel.findByIdAndUpdate(
      requireObjectId(id, 'featured term id'),
      { $set: patch },
      { returnDocument: 'after' },
    );
  }

  async deleteFeaturedTerm(id: string, access: AdminGeoAccess = HQ_ACCESS) {
    assertCanMutateGlobal(access);
    await this.featuredModel.findByIdAndDelete(
      requireObjectId(id, 'featured term id'),
    );
    return { success: true };
  }

  async reorderFeaturedTerms(
    order: string[],
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertCanMutateGlobal(access);
    const ops = order.map((id, i) => ({
      updateOne: {
        filter: { _id: requireObjectId(id, 'featured term id') },
        update: { $set: { sort_order: i } },
      },
    }));
    await this.featuredModel.bulkWrite(ops);
    return { success: true };
  }

  // ── Boost Rules ──
  async getBoostRules(access: AdminGeoAccess = HQ_ACCESS) {
    const rows = await this.boostModel
      .find({
        $or: [{ treatment: 'boost' }, { treatment: { $exists: false } }],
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
          .find({ _id: { $in: offerIds } })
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
  ) {
    assertCanMutateGlobal(access);
    return this.blacklistModel.create(data);
  }

  async deleteBlacklistEntry(id: string, access: AdminGeoAccess = HQ_ACCESS) {
    assertCanMutateGlobal(access);
    await this.blacklistModel.findByIdAndDelete(
      requireObjectId(id, 'blacklist id'),
    );
    return { success: true };
  }

  async bulkImportBlacklist(
    keywords: string[],
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertCanMutateGlobal(access);
    const ops = keywords.map((term) => ({
      updateOne: {
        filter: { term },
        update: { $setOnInsert: { term, reason: 'bulk import' } },
        upsert: true,
      },
    }));
    const result = await this.blacklistModel.bulkWrite(ops);
    return { imported: result.upsertedCount, existing: result.modifiedCount };
  }
}
