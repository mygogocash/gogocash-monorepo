import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { projectIntegrationWithBrandPresentation } from 'src/brand/brand-presentation';
import { Brand } from 'src/brand/schemas/brand.schema';
import { BRAND_PRESENTATION_SELECT } from 'src/offer/home-feed-parent-gate';
import {
  MAX_LANDING_RAILS,
  MAX_LANDING_RAIL_BRANDS,
  landingRailMemberIds,
  normalizeLandingRailMeta,
  normalizeLandingRailsForSave,
  sortLandingRails,
} from 'src/offer/landing-rail.contract';
import { LandingRailConfig } from 'src/offer/schemas/landing-rail-config.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import {
  MAX_TOP_BRANDS,
  normalizeTopBrandEntries,
  resolveDeviceBrandEntries,
  resolveOfferCashbackLabel,
} from 'src/offer/top-brand.contract';
import {
  mirrorTopBrandExtraStoreFlags,
  topBrandMemberIds,
} from 'src/offer/top-brand-membership';
import type { AdminActor } from './activity/admin-activity.actor';
import { AdminActivityService } from './activity/admin-activity.service';
import { SaveLandingRailsDto, SaveTopBrandsDto } from './dto/update-admin.dto';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  activityGeoMetadata,
  assertOfferWritable,
  clampRequestedMarket,
  isHqCountrySet,
  tokensFromOffer,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

/**
 * Admin merchandising for the homepage top brands and curated landing rails.
 * Split out of AdminService; routes stay on AdminController.
 */
@Injectable()
export class AdminMerchandisingService {
  constructor(
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Brand.name) private brandModel: Model<Brand>,
    @InjectModel(TopBrandConfig.name)
    private topBrandConfigModel: Model<TopBrandConfig>,
    @InjectModel(LandingRailConfig.name)
    private landingRailConfigModel: Model<LandingRailConfig>,
    private readonly adminActivity: AdminActivityService,
  ) {}

  private resolveMerchandisingMarket(
    market: string | undefined,
    access: AdminGeoAccess,
  ):
    | { kind: 'legacy' }
    | { kind: 'empty' }
    | { kind: 'market'; market: string } {
    if (isHqCountrySet(access.countrySet) && !market?.trim()) {
      return { kind: 'legacy' };
    }
    const clamped = clampRequestedMarket(market, access.countrySet);
    if (clamped.kind === 'empty') return { kind: 'empty' };
    if (clamped.kind === 'value') {
      return { kind: 'market', market: clamped.value };
    }
    const first = access.countrySet[0];
    return first ? { kind: 'market', market: first } : { kind: 'empty' };
  }

  /** #479 — Top brands may only reference active (non-disabled) offers. */
  private async assertTopBrandOffersEligible(
    offerIds: readonly string[],
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<void> {
    const unique = [
      ...new Set(
        offerIds
          .map((id) => String(id ?? '').trim())
          .filter((id) => id.length > 0),
      ),
    ];
    if (unique.length === 0) return;

    const offers = await this.offerModel
      .find({ _id: { $in: unique } })
      .select('_id disabled status countries_iso countries')
      .lean()
      .exec();
    const byId = new Map(
      (offers ?? []).map((offer) => [String(offer._id), offer]),
    );
    const bad: string[] = [];
    for (const id of unique) {
      const offer = byId.get(id);
      if (!offer || offer.disabled === true) {
        bad.push(id);
        continue;
      }
      const status = String((offer as { status?: unknown }).status ?? '')
        .trim()
        .toLowerCase();
      if (status === 'pending_review' || status === 'rejected') {
        bad.push(id);
        continue;
      }
      if (!isHqCountrySet(access.countrySet)) {
        assertOfferWritable(tokensFromOffer(offer), access);
      }
    }
    if (bad.length > 0) {
      throw new BadRequestException(
        `Disabled or missing offers cannot be top brands: ${bad.join(', ')}`,
      );
    }
  }

  /**
   * Persist a stable Brand identity beside the legacy Offer selection. The
   * server owns this projection so a request cannot attach an Offer to an
   * arbitrary Brand id.
   */
  private async attachCanonicalTopBrandIds(
    ...lists: Array<
      readonly { offerId: string; brandId?: string; cashback: string }[]
    >
  ): Promise<Array<{ offerId: string; brandId?: string; cashback: string }[]>> {
    const offerIds = [
      ...new Set(lists.flatMap((list) => list.map((entry) => entry.offerId))),
    ];
    if (offerIds.length === 0) return lists.map((list) => [...list]);
    const offers = await this.offerModel
      .find({ _id: { $in: offerIds } })
      .select('_id brand_id')
      .lean()
      .exec();
    const brandIdByOfferId = new Map(
      offers.map((offer) => [
        String(offer._id),
        offer.brand_id ? String(offer.brand_id) : undefined,
      ]),
    );
    return lists.map((list) =>
      list.map((entry) => {
        const brandId = brandIdByOfferId.get(entry.offerId);
        return {
          offerId: entry.offerId,
          ...(brandId ? { brandId } : {}),
          cashback: '',
        };
      }),
    );
  }

  /** Saved homepage top-brand config for the admin editor. */
  async getTopBrands(market?: string, access: AdminGeoAccess = HQ_ACCESS) {
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      return {
        order: [],
        orderDesktop: [],
        orderMobile: [],
        brands: [],
        brandsDesktop: [],
        brandsMobile: [],
        items: [],
        maxBrands: MAX_TOP_BRANDS,
      };
    }
    const config =
      resolved.kind === 'legacy'
        ? await this.topBrandConfigModel.findOne().lean().exec()
        : await this.topBrandConfigModel
            .findOne({ market: resolved.market })
            .lean()
            .exec();
    const brandsDesktop = resolveDeviceBrandEntries(config, 'desktop');
    const brandsMobile = resolveDeviceBrandEntries(config, 'mobile');
    const orderDesktop = brandsDesktop.map((entry) => entry.offerId);
    const orderMobile = brandsMobile.map((entry) => entry.offerId);
    const order = orderDesktop;
    const unionIds = [...new Set([...orderDesktop, ...orderMobile])];

    if (unionIds.length === 0) {
      return {
        order: [],
        orderDesktop: [],
        orderMobile: [],
        brands: [],
        brandsDesktop: [],
        brandsMobile: [],
        items: [],
        maxBrands: MAX_TOP_BRANDS,
      };
    }

    const offers = await this.offerModel
      .find({ _id: { $in: unionIds } })
      .exec();
    const brandIds = [
      ...new Set(
        offers
          .map((offer) => offer.brand_id)
          .filter((brandId): brandId is NonNullable<typeof brandId> =>
            Boolean(brandId),
          )
          .map(String),
      ),
    ];
    const brands = brandIds.length
      ? await this.brandModel
          .find({ _id: { $in: brandIds } })
          .select(BRAND_PRESENTATION_SELECT)
          .lean()
      : [];
    const brandById = new Map(
      brands.map((brand) => [String((brand as { _id: unknown })._id), brand]),
    );
    const presentedOffers = offers.map((offer) =>
      projectIntegrationWithBrandPresentation(
        ((offer.brand_id ? brandById.get(String(offer.brand_id)) : undefined) ??
          {}) as Brand,
        offer,
      ),
    );
    const offerById = new Map(
      presentedOffers.map((offer) => [String(offer._id), offer]),
    );

    const withLiveCashback = (
      entries: { offerId: string; cashback: string }[],
    ) =>
      entries.map((entry) => {
        const offer = offerById.get(entry.offerId);
        const brandId = offer?.brand_id ? String(offer.brand_id) : undefined;
        return {
          ...entry,
          ...(brandId ? { brandId } : {}),
          cashback: resolveOfferCashbackLabel(offer),
        };
      });

    const liveDesktop = withLiveCashback(brandsDesktop);
    const liveMobile = withLiveCashback(brandsMobile);

    return {
      order,
      orderDesktop,
      orderMobile,
      brands: liveDesktop,
      brandsDesktop: liveDesktop,
      brandsMobile: liveMobile,
      items: unionIds
        .map((offerId) => offerById.get(offerId))
        .filter((offer) => offer != null),
      maxBrands: MAX_TOP_BRANDS,
    };
  }

  /**
   * Save admin-curated top-brands as ordered compatibility Offer identities.
   * Each persisted entry also carries a server-derived Brand identity once an
   * integration is linked, without changing the existing money-path pointer.
   * Legacy `{ brands }` writes the same list to all three fields.
   * Phase 2 `{ brandsDesktop, brandsMobile }` persists independent orders
   * and mirrors desktop into legacy `brands` for older readers.
   */
  async saveTopBrands(
    input:
      | { offerId: string; cashback: string }[]
      | SaveTopBrandsDto
      | null
      | undefined,
    market?: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    const body: Partial<SaveTopBrandsDto> = Array.isArray(input)
      ? { brands: input }
      : (input ?? {});
    const hasDeviceLists =
      body.brandsDesktop !== undefined || body.brandsMobile !== undefined;

    if (hasDeviceLists) {
      if (
        (body.brandsDesktop?.length ?? 0) > MAX_TOP_BRANDS ||
        (body.brandsMobile?.length ?? 0) > MAX_TOP_BRANDS
      ) {
        throw new BadRequestException(
          `Top brands is limited to ${MAX_TOP_BRANDS} offers.`,
        );
      }
      const brandsDesktop = normalizeTopBrandEntries(
        body.brandsDesktop ?? body.brands,
      );
      const brandsMobile = normalizeTopBrandEntries(
        body.brandsMobile ?? body.brands,
      );
      await this.assertTopBrandOffersEligible(
        topBrandMemberIds(brandsDesktop, brandsMobile),
        access,
      );
      const [persistedDesktop, persistedMobile] =
        await this.attachCanonicalTopBrandIds(brandsDesktop, brandsMobile);
      const resolved = this.resolveMerchandisingMarket(market, access);
      if (resolved.kind === 'empty') {
        throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
      }
      await this.topBrandConfigModel.updateOne(
        resolved.kind === 'legacy' ? {} : { market: resolved.market },
        {
          $set: {
            brands: persistedDesktop,
            brandsDesktop: persistedDesktop,
            brandsMobile: persistedMobile,
            ...(resolved.kind === 'market' ? { market: resolved.market } : {}),
          },
        },
        { upsert: true },
      );
      await mirrorTopBrandExtraStoreFlags(
        this.offerModel,
        topBrandMemberIds(brandsDesktop, brandsMobile),
      );
      if (actor?.id) {
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'top_brands.saved',
          entity_type: 'top_brands',
          summary: 'Saved top brands',
          metadata: activityGeoMetadata(
            resolved.kind === 'market' ? [resolved.market] : [],
            access,
          ),
        });
      }
      return {
        success: true,
        brands: persistedDesktop,
        brandsDesktop: persistedDesktop,
        brandsMobile: persistedMobile,
      };
    }

    const normalizedBrands = normalizeTopBrandEntries(body.brands);
    if ((body.brands?.length ?? 0) > MAX_TOP_BRANDS) {
      throw new BadRequestException(
        `Top brands is limited to ${MAX_TOP_BRANDS} offers.`,
      );
    }
    await this.assertTopBrandOffersEligible(
      topBrandMemberIds(normalizedBrands, normalizedBrands),
      access,
    );
    const [persistedBrands] =
      await this.attachCanonicalTopBrandIds(normalizedBrands);
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }

    await this.topBrandConfigModel.updateOne(
      resolved.kind === 'legacy' ? {} : { market: resolved.market },
      {
        $set: {
          brands: persistedBrands,
          brandsDesktop: persistedBrands,
          brandsMobile: persistedBrands,
          ...(resolved.kind === 'market' ? { market: resolved.market } : {}),
        },
      },
      { upsert: true },
    );
    await mirrorTopBrandExtraStoreFlags(
      this.offerModel,
      topBrandMemberIds(normalizedBrands, normalizedBrands),
    );
    if (actor?.id) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'top_brands.saved',
        entity_type: 'top_brands',
        summary: 'Saved top brands',
        metadata: activityGeoMetadata(
          resolved.kind === 'market' ? [resolved.market] : [],
          access,
        ),
      });
    }
    return {
      success: true,
      brands: persistedBrands,
      brandsDesktop: persistedBrands,
      brandsMobile: persistedBrands,
    };
  }

  /**
   * Admin read for the curated homepage rails ("Trending Brands", "Travel
   * Deals are Here!", "Makeup Must Have!"). Mirrors {@link getTopBrands}: each
   * rail's device lists are returned with live-recomputed cashback, and a
   * shared `items` offer catalog lets the panel render brand names/logos.
   */
  async getLandingRails(market?: string, access: AdminGeoAccess = HQ_ACCESS) {
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      return {
        rails: [],
        items: [],
        maxRails: MAX_LANDING_RAILS,
        maxBrands: MAX_LANDING_RAIL_BRANDS,
      };
    }
    const rails = sortLandingRails(
      resolved.kind === 'legacy'
        ? await this.landingRailConfigModel.find().lean().exec()
        : await this.landingRailConfigModel
            .find({ market: resolved.market })
            .lean()
            .exec(),
    );

    const unionIds = [
      ...new Set(
        rails.flatMap((rail) => [
          ...resolveDeviceBrandEntries(rail, 'desktop').map((e) => e.offerId),
          ...resolveDeviceBrandEntries(rail, 'mobile').map((e) => e.offerId),
        ]),
      ),
    ];

    const offers =
      unionIds.length === 0
        ? []
        : await this.offerModel.find({ _id: { $in: unionIds } }).exec();
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer]),
    );

    const withLiveCashback = (
      entries: { offerId: string; cashback: string }[],
    ) =>
      entries.map((entry) => ({
        offerId: entry.offerId,
        cashback: resolveOfferCashbackLabel(offerById.get(entry.offerId)),
      }));

    return {
      rails: rails.map((rail, index) => {
        const meta = normalizeLandingRailMeta(rail, index);
        const brandsDesktop = withLiveCashback(
          resolveDeviceBrandEntries(rail, 'desktop'),
        );
        const brandsMobile = withLiveCashback(
          resolveDeviceBrandEntries(rail, 'mobile'),
        );
        return {
          railId: meta.railId,
          title: meta.title,
          emoji: meta.emoji,
          link: meta.link,
          cardVariant: meta.cardVariant,
          position: meta.position,
          enabled: meta.enabled,
          orderDesktop: brandsDesktop.map((b) => b.offerId),
          orderMobile: brandsMobile.map((b) => b.offerId),
          brandsDesktop,
          brandsMobile,
        };
      }),
      items: unionIds
        .map((offerId) => offerById.get(offerId))
        .filter((offer) => offer != null),
      maxRails: MAX_LANDING_RAILS,
      maxBrands: MAX_LANDING_RAIL_BRANDS,
    };
  }

  /**
   * Save the full set of curated homepage rails. Replace-set semantics: the
   * admin panel always sends the complete list, so rails whose `railId` is no
   * longer present are removed, and the remaining rails are upserted by
   * `railId`. Each rail's curated offers are validated for eligibility exactly
   * like Top brands. Cashback is never trusted from the client.
   */
  async saveLandingRails(
    input: SaveLandingRailsDto | null | undefined,
    market?: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const rails = normalizeLandingRailsForSave(input?.rails);

    for (const rail of rails) {
      if (
        rail.brandsDesktop.length > MAX_LANDING_RAIL_BRANDS ||
        rail.brandsMobile.length > MAX_LANDING_RAIL_BRANDS
      ) {
        throw new BadRequestException(
          `Each landing rail is limited to ${MAX_LANDING_RAIL_BRANDS} offers.`,
        );
      }
    }

    await this.assertTopBrandOffersEligible(
      landingRailMemberIds(rails),
      access,
    );

    const keepRailIds = rails.map((rail) => rail.railId);
    // Remove rails the admin dropped from the list (replace-set semantics).
    // Country / explicit-market writes must not delete HQ rails that share
    // a railId — identity is `{ railId, market }`.
    await this.landingRailConfigModel
      .deleteMany(
        resolved.kind === 'legacy'
          ? { railId: { $nin: keepRailIds } }
          : { market: resolved.market, railId: { $nin: keepRailIds } },
      )
      .exec();

    for (const rail of rails) {
      try {
        await this.landingRailConfigModel.updateOne(
          resolved.kind === 'legacy'
            ? { railId: rail.railId }
            : { railId: rail.railId, market: resolved.market },
          {
            $set: {
              railId: rail.railId,
              title: rail.title,
              emoji: rail.emoji,
              link: rail.link,
              cardVariant: rail.cardVariant,
              position: rail.position,
              enabled: rail.enabled,
              brands: rail.brands,
              brandsDesktop: rail.brandsDesktop,
              brandsMobile: rail.brandsMobile,
              ...(resolved.kind === 'market'
                ? { market: resolved.market }
                : {}),
            },
          },
          { upsert: true },
        );
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 11000
        ) {
          throw new BadRequestException(
            'A landing rail with this id already exists in this market.',
          );
        }
        throw error;
      }
    }

    if (actor?.id) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'landing_rails.saved',
        entity_type: 'landing_rails',
        summary: 'Saved landing rails',
        metadata: activityGeoMetadata(
          resolved.kind === 'market' ? [resolved.market] : [],
          access,
        ),
      });
    }
    return { success: true, rails };
  }
}
