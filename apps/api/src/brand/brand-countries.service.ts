import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { ClientSession, Model, QueryFilter, Types } from 'mongoose';
import {
  ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE,
  type AdminV2BrandCountriesResponse,
  type AdminV2BrandShopSlugCheck,
  type AdminV2BrandShopSlugRefusal,
} from '@gogocash/contracts';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  activityGeoMetadata,
  assertBrandMutable,
  assertCanMutateGlobal,
  assertInScope,
  isHqCountrySet,
  tokensFromOffer,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { CountriesService } from 'src/countries/countries.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { Offer, OfferDocument } from '../offer/schemas/offer.schema';
import {
  brandCountriesNotAppliedSummary,
  brandCountriesSummary,
  changedBrandCountries,
  normalizeBrandCountryCodes,
  sameBrandCountries,
  storedBrandCountries,
} from './brand-countries';
import { brandCountriesFromPrograms } from './brand-countries-backfill';
import { isShopSlugFormat, shopSlugTakenFilter } from './brand-slug';
import type { BrandMutationActor } from './brand.service';
import { Brand, BrandDocument } from './schemas/brand.schema';

const COUNTRY_LIST_UNAVAILABLE =
  'The country list cannot be read right now. Try again.';

/** The guarded write missed: the stored list is not the one read. */
class BrandCountriesChangedSinceRead extends Error {}

/** The same rule as `BrandService`'s brand writes: a signed-in admin. */
function requireMutationActor(actor: BrandMutationActor): BrandMutationActor {
  const id = actor?.id?.trim();
  if (!id) {
    throw new BadRequestException(
      'An authenticated administrator is required for this mutation.',
    );
  }
  return { id, label: actor.label?.trim() || id };
}

/**
 * #4365 (BE-26): the brand country list and the shop slug check, the new
 * brand routes on `BrandController`, kept out of the founder-locked
 * `brand.service.ts`.
 */
@Injectable()
export class BrandCountriesService {
  constructor(
    @InjectModel(Brand.name) private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly adminActivity: AdminActivityService,
    // The country registry a brand's country list is checked against.
    // Optional so a spec can build the service without it; a save then
    // fails closed (503).
    @Optional()
    private readonly countries?: CountriesService,
  ) {}

  /**
   * `PUT /brand/:id/countries` replaces the brand's country list. Codes are
   * ISO-2 from the country registry (trimmed, upper case, a repeat dropped,
   * order kept); an empty list means worldwide. Same access as the other
   * brand writes: the brand in the admin's markets, every country added or
   * removed in them, and worldwide (either side) only for head office or a
   * region. One Platform activity event per change, recorded before the
   * write and in its transaction once integrity v2 is on. The write lands
   * only while the stored list is still the one read. When it misses, the
   * list is read again: already the one sent (a double click, a retry) is
   * 200, anything else 409. A missed write keeps no event of its own: the
   * integrity v2 transaction drops it, and before integrity v2 a second
   * event (`brand.countries.update_not_applied`) says it did not land.
   *
   * Expand phase: `is_global` and `default_country` are not touched, and
   * nothing customer-facing reads the list yet. Nor do the other brand writes
   * touch the list (no dual write), so the switch step must reconcile every
   * brand first (`brand-countries-backfill.ts`).
   */
  async setCountries(
    id: string,
    countries: readonly unknown[],
    access: AdminGeoAccess,
    actor: BrandMutationActor,
  ): Promise<AdminV2BrandCountriesResponse> {
    const admin = requireMutationActor(actor);
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) {
      throw new NotFoundException(ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE);
    }
    const brandId = new Types.ObjectId(id);
    const registry = await this.countryRegistryCodes();
    const next = normalizeBrandCountryCodes(countries, registry);
    if (!next) {
      throw new BadRequestException(ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE);
    }
    const brand = (await this.brandModel
      .findById(brandId, 'brand_name is_global default_country countries')
      .lean()) as {
      _id: Types.ObjectId;
      brand_name?: string;
      is_global?: boolean;
      default_country?: string;
      countries?: unknown;
    } | null;
    if (!brand) {
      throw new NotFoundException(ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE);
    }
    const before = storedBrandCountries(brand.countries);
    const hq = isHqCountrySet(access.countrySet);
    // A brand with no list yet reads as the backfill would fill it from its
    // programs (worldwide when one is sold in every market), so a country
    // team cannot drop another market's country, or narrow a brand sold
    // everywhere, before the backfill has run; and the event names the
    // markets it read as.
    const variants =
      !hq || before === null
        ? await this.offerModel
            .find({ brand_id: brand._id })
            .select('countries_iso countries is_global')
            .lean()
        : [];
    if (!hq) {
      assertBrandMutable({
        isGlobal: brand.is_global,
        defaultCountry: brand.default_country,
        variantTokens: variants.flatMap((variant) => tokensFromOffer(variant)),
        access,
      });
    }
    const readBefore: readonly string[] | null =
      before ?? brandCountriesFromPrograms(brand, variants, registry).countries;
    const response: AdminV2BrandCountriesResponse = {
      id: String(brandId),
      countries: next,
      worldwide: next.length === 0,
    };
    if (sameBrandCountries(before, next)) return response;
    if (!hq) {
      const wasWorldwide = readBefore !== null && readBefore.length === 0;
      if (wasWorldwide || next.length === 0) assertCanMutateGlobal(access);
      const changed = changedBrandCountries(readBefore ?? [], next);
      if (changed.length > 0) assertInScope(changed, access.countrySet);
    }
    const event = {
      actor_type: 'admin' as const,
      actor_id: admin.id,
      actor_label: admin.label,
      action: 'brand.countries.updated',
      entity_type: 'brand',
      entity_id: String(brandId),
      summary: brandCountriesSummary(next, before),
      metadata: {
        ...activityGeoMetadata(
          [...new Set([...(readBefore ?? []), ...next])],
          access,
        ),
        brand_name: brand.brand_name,
        countries_before: before,
        countries: next,
        worldwide: next.length === 0,
      },
    };
    // Written only while the list is still the one read above, so a save
    // that landed in between (and the markets it set) is never overwritten.
    const unchanged: QueryFilter<Brand> =
      brand.countries === undefined
        ? { _id: brandId, countries: mongoose.trusted({ $exists: false }) }
        : ({ _id: brandId, countries: brand.countries } as QueryFilter<Brand>);
    const write = async (session?: ClientSession) => {
      // The event first: before integrity v2 there is no transaction, and a
      // change must never land unrecorded. A write that misses below throws,
      // so the integrity v2 transaction drops its event; on the legacy path
      // the event stays, and the miss is recorded after it.
      await this.adminActivity.appendRequired(event, session);
      const updated = await this.brandModel
        .findOneAndUpdate(
          unchanged,
          { $set: { countries: next } },
          { returnDocument: 'after', ...(session ? { session } : {}) },
        )
        .lean();
      if (!updated) throw new BrandCountriesChangedSinceRead();
    };
    let legacyEventStands = false;
    try {
      await this.categoryIntegrity.withNormalWrite({
        legacy: async () => {
          try {
            await write();
          } catch (error) {
            if (error instanceof BrandCountriesChangedSinceRead) {
              legacyEventStands = true;
            }
            throw error;
          }
        },
        enforced: () =>
          this.categoryIntegrity.withIntegrityMutation((session) =>
            write(session),
          ),
      });
    } catch (error) {
      if (!(error instanceof BrandCountriesChangedSinceRead)) throw error;
      // Another save changed the list since the read. Read it again: when it
      // is already the one sent (a double click, a retry), this save's
      // outcome stands.
      const stored = (await this.brandModel
        .findById(brandId, 'countries')
        .lean()) as { countries?: unknown } | null;
      const now = stored ? storedBrandCountries(stored.countries) : null;
      if (legacyEventStands) {
        await this.adminActivity.appendRequired({
          ...event,
          action: 'brand.countries.update_not_applied',
          summary: brandCountriesNotAppliedSummary(next, now),
          metadata: { ...event.metadata, countries_now: now },
        });
      }
      if (sameBrandCountries(now, next)) return response;
      throw new ConflictException(ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE);
    }
    return response;
  }

  /** The registry's ISO-2 codes; fails closed when it cannot be read. */
  private async countryRegistryCodes(): Promise<ReadonlySet<string>> {
    if (!this.countries) {
      throw new ServiceUnavailableException(COUNTRY_LIST_UNAVAILABLE);
    }
    try {
      return new Set(await this.countries.listIso2Codes());
    } catch {
      throw new ServiceUnavailableException(COUNTRY_LIST_UNAVAILABLE);
    }
  }

  /**
   * `GET /brand/shop-slug-check`, what Create brand asks while the admin
   * types. Lower case after a trim, never folded: anything but lowercase
   * letters, numbers and single hyphens (none at either end) is
   * `invalid_format`. Taken is the save's own rule, another brand's
   * `shop_slug`; the brand being edited is left out.
   */
  async checkShopSlug(
    typed: string,
    brandId?: string,
  ): Promise<AdminV2BrandShopSlugCheck> {
    const slug = (typed ?? '').trim().toLowerCase();
    let reason: AdminV2BrandShopSlugRefusal | null = null;
    if (!slug) {
      reason = 'empty';
    } else if (!isShopSlugFormat(slug)) {
      reason = 'invalid_format';
    } else {
      const own = (brandId ?? '').trim();
      const exclude = /^[a-f0-9]{24}$/i.test(own)
        ? new Types.ObjectId(own)
        : undefined;
      const holder = await this.brandModel
        .findOne(shopSlugTakenFilter(slug, exclude))
        .select('_id')
        .lean()
        .exec();
      if (holder) reason = 'taken';
    }
    return { slug, available: reason === null, reason };
  }
}
