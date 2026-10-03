import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Brand, type BrandMainLink } from 'src/brand/schemas/brand.schema';
import { mongoSetUpdate } from 'src/common/mongo-query';
import {
  normalizeOfferDisplayTags,
  parseOfferDisplayTagsField,
} from 'src/offer/offer-display-tags.util';
import { Offer } from 'src/offer/schemas/offer.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { toIso2Server } from 'src/utils/country';

import { AdminService } from '../admin.service';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  activityGeoMetadata,
  assertInScope,
  assertOfferWritable,
  brandMediaEditRights,
  tokensFromOffer,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS as OFFER_FIELDS,
  brandPageMedia as pageMedia,
  effectiveMainLinkId,
  isWorldwideLink,
  linkCountries,
  orderProgrammes,
  programmeView,
  type BrandPageMedia,
  type OfferMediaFields,
  type ProgrammeOffer,
  type ProgrammeState,
  type ProgrammeView,
} from './brand-page.util';
import {
  LINK_HEALTH_FIELDS,
  suggestMainLink,
  type LinkHealth,
  type LinkSuggestion,
} from './link-suggestion.util';

const BRAND_FIELDS = BRAND_PAGE_BRAND_FIELDS;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export type PageOffer = ProgrammeOffer & {
  _id: Types.ObjectId;
  brand_id?: Types.ObjectId | null;
  countries?: string | null;
  countries_iso?: string[] | null;
  is_global?: boolean;
  categories?: string | null;
  offer_display_tags?: unknown;
  extra_store?: boolean;
  is_platform?: boolean;
} & OfferMediaFields &
  LinkHealth;

export type PageBrand = BrandPageMedia & {
  _id: Types.ObjectId;
  brand_name?: string;
  is_global?: boolean;
  default_country?: string;
  main_links?: BrandMainLink[];
};

export type BrandListQuery = {
  country: string;
  search?: string;
  multi?: string;
  status?: string;
  page?: number | string;
  limit?: number | string;
};

export type BrandListRow = {
  kind: 'brand' | 'programme';
  brand_id: string | null;
  offer_id: string | null;
  name: string;
  category: string;
  logo: string;
  programmes: Array<{
    offer_id: string;
    name: string;
    partner: string;
    state: ProgrammeState;
  }>;
  main_link: { offer_id: string; name: string } | null;
  customer_rate: number | null;
  status: 'live' | 'inactive';
  /** Every link in the row is used worldwide. */
  worldwide: boolean;
};

export type BrandInfoUpdate = {
  name?: string;
  top_brands?: boolean;
  platform?: boolean;
  offer_display_tags?: unknown;
};

type PageContext = {
  brand: PageBrand;
  /** `ALL` or a country code: the tab being shown. */
  country: string;
  /** Links shown on this tab. */
  offers: PageOffer[];
  allOffers: PageOffer[];
  /** Every link of the brand, with the countries it is main in. */
  views: ProgrammeView[];
  /** Countries the brand's links work in, in tab order. */
  countries: string[];
  mainByCountry: Map<string, string | null>;
  /** Links shown on this tab, main link first. */
  programmes: ProgrammeView[];
  mainId: string | null;
  isHq: boolean;
  /** Countries this admin may see (the whole list for HQ). */
  visible: string[];
  /** Brand-wide media this admin may replace (#2876). */
  mediaEdit: { logo: boolean; cover: boolean };
};

/** One Top Brands change made by a save, so it can be put back. */
type TopBrandsMove = { id: string; was: boolean };

/** Brand-info fields in words, for the activity log. */
function infoLabels(patch: Record<string, unknown>): string[] {
  const labels: Record<string, string> = {
    offer_name_display: 'brand name',
    is_platform: 'platform brand',
    offer_display_tags: 'tags',
  };
  return Object.keys(patch)
    .map((key) => labels[key])
    .filter((label): label is string => !!label);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function idOf(offer: { _id: unknown }): string {
  return String(offer._id);
}

/** The worldwide tab: offers sold everywhere rather than in one country. */
const GLOBAL_TAB = 'GLOBAL';
const WORLDWIDE_TOKENS = new Set(['GLOBAL', 'INTERNATIONAL']);
/** Brand-wide main-link pick, made on the page's All tab. */
const ALL_VIEW = 'ALL';
/** Same order as the admin's country tabs; other countries follow A–Z. */
const MARKET_TABS = ['TH', 'SG', 'MY', 'ID', 'PH', 'VN'];

function tabOrder(a: string, b: string): number {
  const ia = MARKET_TABS.indexOf(a);
  const ib = MARKET_TABS.indexOf(b);
  if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  return a.localeCompare(b);
}

/** A worldwide link works in every market, so it brings every market tab. */
export function brandCountries(views: readonly ProgrammeView[]): string[] {
  const set = new Set(views.flatMap((v) => v.countries));
  if (views.some((v) => v.is_worldwide)) MARKET_TABS.forEach((c) => set.add(c));
  return [...set].sort(tabOrder);
}

export function serving(
  views: readonly ProgrammeView[],
  country: string,
): ProgrammeView[] {
  return views.filter((v) => v.is_worldwide || v.countries.includes(country));
}

function normalizeCountry(country: string): string {
  const raw = text(country).toUpperCase();
  if (WORLDWIDE_TOKENS.has(raw)) return GLOBAL_TAB;
  const iso = toIso2Server(country);
  if (!/^[A-Z]{2}$/.test(iso)) {
    throw new BadRequestException('Pick a country, e.g. TH.');
  }
  return iso;
}

/**
 * The indexed pre-filter for one country tab: flagged worldwide, tagged with
 * the country or a worldwide token, or not yet carrying `countries_iso` (those
 * rows list their countries only in the legacy text, which `inCountry` reads).
 * Always a superset of `inCountry`, never narrower.
 */
function countryCandidatesFilter(country: string) {
  const tokens =
    country === GLOBAL_TAB
      ? ['INTERNATIONAL', 'GLOBAL']
      : [country, 'INTERNATIONAL', 'GLOBAL'];
  return {
    $or: [
      { is_global: true },
      { countries_iso: { $in: tokens } },
      { countries_iso: { $in: [null, []] } },
    ],
  };
}

/** A worldwide link counts in every country; the Global tab lists only those. */
function inCountry(offer: PageOffer, country: string): boolean {
  if (isWorldwideLink(offer)) return true;
  if (country === GLOBAL_TAB) return false;
  return linkCountries(offer).includes(country);
}

function savedAt(entry: BrandMainLink): number {
  const t = entry.set_at ? new Date(entry.set_at).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

/** The latest pick saved for a country (two saves at once can leave two). */
function storedMain(brand: PageBrand, country: string): BrandMainLink | null {
  const entries = (brand.main_links ?? []).filter((l) => l.country === country);
  if (!entries.length) return null;
  return entries.reduce((a, b) => (savedAt(b) >= savedAt(a) ? b : a));
}

/** The main link of every country the brand works in. */
export function mainsByCountry(
  brand: PageBrand,
  views: readonly ProgrammeView[],
  countries: readonly string[],
): Map<string, string | null> {
  return new Map(
    countries.map((c) => [
      c,
      effectiveMainLinkId(serving(views, c), ...pickedIds(brand, c)),
    ]),
  );
}

/** Links that are the main link in at least one country of the brand. */
function mainLinksAnywhere(ctx: {
  mainByCountry: Map<string, string | null>;
}): Set<string> {
  return new Set(
    [...ctx.mainByCountry.values()].filter((id): id is string => !!id),
  );
}

/** The country's own pick first, then the brand-wide pick from the All tab. */
function pickedIds(brand: PageBrand, country: string): Array<string | null> {
  const own = country === ALL_VIEW ? null : storedMain(brand, country);
  const all = storedMain(brand, ALL_VIEW);
  return [own ? String(own.offer_id) : null, all ? String(all.offer_id) : null];
}

function displayCategory(offer: PageOffer): string {
  const tags = normalizeOfferDisplayTags(offer.offer_display_tags);
  if (tags.brand_category_enabled && tags.brand_category_label) {
    return tags.brand_category_label;
  }
  return text(offer.categories).split(',')[0]?.trim() ?? '';
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}

@Injectable()
export class BrandPagesService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    private readonly adminService: AdminService,
    private readonly activity: AdminActivityService,
    private readonly categoryIntegrity: CategoryIntegrityService,
  ) {}

  /**
   * Links per brand across every country, which decides whether a brand with
   * one link in this country still opens as a brand page. One grouped count
   * on the indexed `brand_id`, limited to the brands on this page.
   */
  private async linksPerBrand(
    brands: readonly PageBrand[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!brands.length) return counts;
    // Both spellings, so a brand_id stored as a string counts as before.
    const ids = brands.flatMap((b) => [
      new Types.ObjectId(String(b._id)),
      String(b._id),
    ]);
    const rows = await this.offerModel.aggregate<{ _id: unknown; n: number }>([
      { $match: { brand_id: { $in: ids } } },
      { $group: { _id: '$brand_id', n: { $sum: 1 } } },
    ]);
    for (const row of rows) {
      const key = String(row._id);
      counts.set(key, (counts.get(key) ?? 0) + row.n);
    }
    return counts;
  }

  /** Brands in one country: grouped brands plus loose links as one-programme rows. */
  async list(query: BrandListQuery, access: AdminGeoAccess) {
    const country = normalizeCountry(query.country);
    assertInScope([country], access.countrySet);

    // The query returns a superset of the country's rows through the indexed
    // arms; `inCountry` stays the exact rule, so the page is unchanged.
    const candidates = (await this.offerModel
      .find(countryCandidatesFilter(country), OFFER_FIELDS)
      .lean()) as unknown as PageOffer[];
    const offers = candidates.filter((o) => inCountry(o, country));
    const brandIds = [
      ...new Set(
        offers.filter((o) => o.brand_id).map((o) => String(o.brand_id)),
      ),
    ];
    const brands = brandIds.length
      ? ((await this.brandModel
          .find({ _id: { $in: brandIds } }, BRAND_FIELDS)
          .lean()) as unknown as PageBrand[])
      : [];
    const brandById = new Map(brands.map((b) => [String(b._id), b]));
    const linksPerBrand = await this.linksPerBrand(brands);

    const grouped = new Map<string, PageOffer[]>();
    const loose: PageOffer[] = [];
    for (const offer of offers) {
      const brand = offer.brand_id
        ? brandById.get(String(offer.brand_id))
        : null;
      if (!brand) {
        loose.push(offer);
        continue;
      }
      const key = String(brand._id);
      grouped.set(key, [...(grouped.get(key) ?? []), offer]);
    }

    // A brand with one link in total opens that link's own page.
    const rows: BrandListRow[] = [
      ...[...grouped].map(([key, members]) => {
        const brand = brandById.get(key)!;
        return (linksPerBrand.get(key) ?? 0) > 1
          ? this.brandRow(brand, members, country)
          : this.looseRow(members[0], brand);
      }),
      ...loose.map((offer) => this.looseRow(offer)),
    ];

    const search = text(query.search).toLowerCase();
    const filtered = rows
      .filter((row) => query.multi !== 'true' || row.programmes.length > 1)
      .filter((row) => !query.status || row.status === query.status)
      .filter(
        (row) =>
          !search ||
          row.name.toLowerCase().includes(search) ||
          row.programmes.some(
            (p) =>
              p.name.toLowerCase().includes(search) ||
              p.partner.toLowerCase().includes(search),
          ),
      )
      .sort((a, b) => a.name.localeCompare(b.name));

    const limit = positiveInt(query.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const page = positiveInt(query.page, 1, Number.MAX_SAFE_INTEGER);
    return {
      data: filtered.slice((page - 1) * limit, page * limit),
      page,
      limit,
      total: filtered.length,
      totalPages: Math.ceil(filtered.length / limit),
    };
  }

  async get(brandId: string, country: string, access: AdminGeoAccess) {
    return this.present(await this.load(brandId, country, access));
  }

  /**
   * Brand info is the brand's identity: set once and written into every link
   * of the brand, in every country. Only the fields on screen are written, in
   * one write (a transaction once the save switch is on), so a name change can
   * never touch a link's rate, Max cap or media (#2837). Top Brands sits on
   * the links that are a main link somewhere, through the programme save so
   * its membership rules apply.
   */
  async updateInfo(
    brandId: string,
    view: string,
    dto: BrandInfoUpdate,
    access: AdminGeoAccess,
    actor: AdminActor,
  ) {
    const ctx = await this.load(brandId, view, access);
    const patch: Record<string, unknown> = {};
    if (dto.name !== undefined) {
      const name = text(dto.name);
      if (!name) throw new BadRequestException('Name cannot be empty.');
      patch.offer_name_display = name;
    }
    if (dto.platform !== undefined) patch.is_platform = dto.platform;
    if (dto.offer_display_tags !== undefined) {
      patch.offer_display_tags = parseOfferDisplayTagsField(
        dto.offer_display_tags,
      );
    }
    if (!Object.keys(patch).length && dto.top_brands === undefined) {
      throw new BadRequestException('Nothing to save.');
    }
    const holders = mainLinksAnywhere(ctx);
    // With no main link yet, Top Brands can be switched off or left as it is,
    // but not switched on: there is no link to carry it.
    const alreadyTopBrand = ctx.allOffers.some((o) => o.extra_store === true);
    if (dto.top_brands === true && !holders.size && !alreadyTopBrand) {
      throw new ConflictException(
        'Choose a main link first. Top Brands shows the brand through its main link.',
      );
    }
    const setsTopBrands =
      dto.top_brands === false || (dto.top_brands === true && holders.size > 0);
    for (const offer of ctx.allOffers) {
      assertOfferWritable(tokensFromOffer(offer), access);
    }

    // The brand info reaches every link first, on its own, so a Top Brands
    // failure (the curated list is full) never leaves two names behind.
    if (Object.keys(patch).length) {
      await this.writeInfo(
        ctx.views.map((link) => new Types.ObjectId(link.offer_id)),
        patch,
      );
    }
    let topBrandsSaved = false;
    try {
      if (setsTopBrands) {
        await this.applyTopBrands(
          ctx.allOffers,
          (id) => dto.top_brands === true && holders.has(id),
          access,
        );
        topBrandsSaved = true;
      }
    } finally {
      const changed = [
        ...infoLabels(patch),
        ...(topBrandsSaved ? ['Top Brands'] : []),
      ];
      if (changed.length) {
        await this.activity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'brand.info.updated',
          entity_type: 'brand',
          entity_id: String(ctx.brand._id),
          summary: `Changed the ${changed.join(', ')} on ${ctx.views.length} links`,
          metadata: {
            ...activityGeoMetadata(ctx.countries, access),
            view: ctx.country,
            fields: Object.keys(patch),
            top_brands: topBrandsSaved ? dto.top_brands : undefined,
          },
        });
      }
    }
    return this.get(brandId, view, access);
  }

  /** One write for every link's brand-info fields, and nothing else. */
  private async writeInfo(
    ids: Types.ObjectId[],
    patch: Record<string, unknown>,
  ): Promise<void> {
    const filter = { _id: { $in: ids } };
    await this.categoryIntegrity.withNormalWrite({
      legacy: () =>
        this.offerModel.updateMany(filter, mongoSetUpdate(patch)).exec(),
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation((session) =>
          this.offerModel
            .updateMany(filter, mongoSetUpdate(patch), { session })
            .exec(),
        ),
    });
  }

  /**
   * On a country tab the pick is for that country. On the All tab it is the
   * brand-wide pick: it replaces the country picks wherever that link works.
   */
  async setMainLink(
    brandId: string,
    view: string,
    offerId: string,
    access: AdminGeoAccess,
    actor: AdminActor,
  ) {
    const ctx = await this.load(brandId, view, access);
    // The tab as the page resolved it ('th' -> 'TH', 'global' -> 'ALL').
    const tab = ctx.country;
    const target = ctx.offers.find((o) => idOf(o) === String(offerId));
    const targetView = ctx.views.find((v) => v.offer_id === String(offerId));
    if (!target || !targetView) {
      throw new NotFoundException(
        tab === ALL_VIEW
          ? 'That programme is not part of this brand.'
          : 'That programme is not part of this brand in this country.',
      );
    }
    assertOfferWritable(tokensFromOffer(target), access);
    if (targetView.state === 'cashback_not_allowed') {
      throw new ConflictException(
        'The partner does not allow cashback on this programme, so it cannot be the main link.',
      );
    }
    if (targetView.state !== 'live') {
      throw new ConflictException(
        'Only a live programme can be the main link. Switch it on first.',
      );
    }

    const affected =
      tab === ALL_VIEW
        ? targetView.is_worldwide
          ? ctx.countries
          : targetView.countries
        : [tab];
    const cleared = tab === ALL_VIEW ? [ALL_VIEW, ...affected] : [tab];
    const entry: BrandMainLink = {
      country: ctx.country,
      offer_id: target._id,
      set_by: actor.label,
      set_at: new Date(),
    };
    const entries = [entry, ...this.keptFromOldAllPick(ctx, affected)];
    const brandAfter: PageBrand = {
      ...ctx.brand,
      main_links: [
        ...(ctx.brand.main_links ?? []).filter(
          (l) => !cleared.includes(l.country),
        ),
        ...entries,
      ],
    };

    // Top Brands moves first and is put back if it fails, so a full curated
    // list or an out-of-scope link never leaves a half-saved main link.
    let topBrandsMoved: TopBrandsMove[] = [];
    if (ctx.allOffers.some((o) => o.extra_store === true)) {
      const mainsAfter = mainsByCountry(brandAfter, ctx.views, ctx.countries);
      const mainAnywhere = mainLinksAnywhere({ mainByCountry: mainsAfter });
      const gaining = new Set(
        affected
          .map((c) => mainsAfter.get(c))
          .filter((id): id is string => !!id),
      );
      const holdsNow = (o: PageOffer) => o.extra_store === true;
      for (const offer of ctx.allOffers) {
        const id = idOf(offer);
        const changes =
          (holdsNow(offer) && !mainAnywhere.has(id)) ||
          (!holdsNow(offer) && gaining.has(id));
        if (changes) assertOfferWritable(tokensFromOffer(offer), access);
      }
      topBrandsMoved = await this.applyTopBrands(
        ctx.allOffers,
        (id, offer) =>
          holdsNow(offer) ? mainAnywhere.has(id) : gaining.has(id),
        access,
      );
    }

    // One write: drop the picks being replaced and add the new ones together,
    // so a failure can never leave the brand with no main link. Other
    // countries' picks are kept as stored, not as read, so a colleague's
    // pick saved meanwhile for another country survives.
    try {
      await this.brandModel.updateOne(
        { _id: ctx.brand._id },
        [
          {
            $set: {
              main_links: {
                $concatArrays: [
                  {
                    $filter: {
                      input: { $ifNull: ['$main_links', []] },
                      cond: { $not: [{ $in: ['$$this.country', cleared] }] },
                    },
                  },
                  // $literal: stored exactly as given, never read as a path.
                  { $literal: entries },
                ],
              },
            },
          },
        ],
        // Mongoose refuses an update pipeline without this.
        { updatePipeline: true },
      );
    } catch (error) {
      // The brand still has its old main links: put Top Brands back too.
      await this.undoTopBrands(topBrandsMoved, access);
      throw error;
    }

    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'brand.main_link.set',
      entity_type: 'brand',
      entity_id: String(ctx.brand._id),
      summary: `Main link for ${tab === ALL_VIEW ? 'all countries' : tab}: ${targetView.name}`,
      metadata: {
        ...activityGeoMetadata(affected, access),
        offer_id: idOf(target),
        view: ctx.country,
        previous_offer_id: ctx.mainId,
      },
    });
    return this.get(brandId, view, access);
  }

  /**
   * Sets Top Brands so `wanted` holds it: links letting go first (freeing
   * room in the capacity-limited list), then links taking it. If a write
   * fails, the ones already made are put back and the error is passed on.
   */
  private async applyTopBrands(
    offers: PageOffer[],
    wanted: (id: string, offer: PageOffer) => boolean,
    access: AdminGeoAccess,
  ): Promise<TopBrandsMove[]> {
    const losers = offers.filter(
      (o) => o.extra_store === true && !wanted(idOf(o), o),
    );
    const gainers = offers.filter(
      (o) => o.extra_store !== true && wanted(idOf(o), o),
    );
    const done: TopBrandsMove[] = [];
    try {
      for (const o of losers) {
        await this.adminService.updateOffer(
          idOf(o),
          { extra_store: false },
          access,
        );
        done.push({ id: idOf(o), was: true });
      }
      for (const o of gainers) {
        await this.adminService.updateOffer(
          idOf(o),
          { extra_store: true },
          access,
        );
        done.push({ id: idOf(o), was: false });
      }
    } catch (error) {
      await this.undoTopBrands(done, access);
      throw error;
    }
    return done;
  }

  /** Puts Top Brands back as it was, newest move first, best effort. */
  private async undoTopBrands(done: TopBrandsMove[], access: AdminGeoAccess) {
    for (const { id, was } of [...done].reverse()) {
      await this.adminService
        .updateOffer(id, { extra_store: was }, access)
        .catch(() => undefined);
    }
  }

  /**
   * A new All-tab pick replaces the old one only where the new link works.
   * Countries that still relied on the old pick (and have a real choice)
   * keep it as their own pick.
   */
  private keptFromOldAllPick(
    ctx: PageContext,
    affected: string[],
  ): BrandMainLink[] {
    if (ctx.country !== ALL_VIEW) return [];
    const oldAll = storedMain(ctx.brand, ALL_VIEW);
    if (!oldAll) return [];
    const oldId = String(oldAll.offer_id);
    return ctx.countries
      .filter(
        (c) =>
          !affected.includes(c) &&
          ctx.mainByCountry.get(c) === oldId &&
          !storedMain(ctx.brand, c) &&
          serving(ctx.views, c).filter((v) => v.state === 'live').length > 1,
      )
      .map((c) => ({ ...oldAll, country: c }));
  }

  private async load(
    brandId: string,
    rawView: string,
    access: AdminGeoAccess,
  ): Promise<PageContext> {
    if (!Types.ObjectId.isValid(brandId)) {
      throw new BadRequestException('Invalid brand id.');
    }
    const isHq = access.countrySet === 'all';
    const upper = text(rawView).toUpperCase();
    const view =
      upper === ALL_VIEW || upper === GLOBAL_TAB
        ? ALL_VIEW
        : normalizeCountry(rawView);
    if (view === ALL_VIEW) {
      if (!isHq) {
        throw new ForbiddenException('Pick a country tab.');
      }
    } else {
      assertInScope([view], access.countrySet);
    }

    const brand = (await this.brandModel
      .findById(brandId, BRAND_FIELDS)
      .lean()) as unknown as PageBrand | null;
    if (!brand) throw new NotFoundException('Brand not found.');

    const allOffers = (await this.offerModel
      .find(
        { brand_id: new Types.ObjectId(brandId) },
        `${OFFER_FIELDS} ${LINK_HEALTH_FIELDS}`,
      )
      .lean()) as unknown as PageOffer[];
    const plain = allOffers.map((o) => programmeView(o));
    const countries = brandCountries(plain);
    if (view !== ALL_VIEW && !countries.includes(view)) {
      throw new NotFoundException(
        `${brand.brand_name ?? 'This brand'} has no programme in ${view}.`,
      );
    }
    if (!allOffers.length) {
      throw new NotFoundException(
        `${brand.brand_name ?? 'This brand'} has no programme yet.`,
      );
    }

    const mainByCountry = mainsByCountry(brand, plain, countries);
    const views = plain.map((v) => ({
      ...v,
      main_in: countries.filter((c) => mainByCountry.get(c) === v.offer_id),
    }));
    const shown = view === ALL_VIEW ? views : serving(views, view);
    const mainId =
      view === ALL_VIEW
        ? effectiveMainLinkId(views, ...pickedIds(brand, ALL_VIEW))
        : (mainByCountry.get(view) ?? null);
    const shownIds = new Set(shown.map((v) => v.offer_id));
    return {
      brand,
      country: view,
      offers: allOffers.filter((o) => shownIds.has(idOf(o))),
      allOffers,
      views,
      countries,
      mainByCountry,
      programmes: orderProgrammes(shown, mainId),
      mainId,
      isHq,
      visible: isHq
        ? countries
        : countries.filter((c) => access.countrySet.includes(c)),
      mediaEdit: brandMediaEditRights({
        isGlobal: brand.is_global,
        defaultCountry: brand.default_country,
        variantTokens: allOffers.flatMap((o) => tokensFromOffer(o)),
        access,
      }),
    };
  }

  private present(ctx: PageContext) {
    const { brand, country, allOffers, views, countries, mainId } = ctx;
    const byId = new Map(allOffers.map((o) => [idOf(o), o]));
    const allPick = storedMain(brand, ALL_VIEW);
    const firstLive = views.find((v) => v.state === 'live');
    const infoSourceId =
      (allPick && views.some((v) => v.offer_id === String(allPick.offer_id))
        ? String(allPick.offer_id)
        : null) ??
      countries.map((c) => ctx.mainByCountry.get(c)).find(Boolean) ??
      firstLive?.offer_id ??
      views[0]?.offer_id;
    const source = infoSourceId ? byId.get(infoSourceId) : undefined;
    const shownMain = mainId ? byId.get(mainId) : undefined;

    // A country-scoped admin sees only their own countries.
    const inScope = (list: string[]) =>
      ctx.isHq ? list : list.filter((c) => ctx.visible.includes(c));
    const linkTotal = ctx.isHq
      ? views.length
      : views.filter(
          (v) =>
            v.is_worldwide || v.countries.some((c) => ctx.visible.includes(c)),
        ).length;

    return {
      brand: { _id: String(brand._id), name: text(brand.brand_name) },
      view: country,
      tabs: this.tabs(ctx),
      countries: inScope(countries),
      link_total: linkTotal,
      media: pageMedia(brand, shownMain ?? source),
      media_edit: ctx.mediaEdit,
      info: {
        name: text(source?.offer_name_display) || text(brand.brand_name),
        category: source ? displayCategory(source) : '',
        offer_display_tags: normalizeOfferDisplayTags(
          source?.offer_display_tags,
        ),
        top_brands: allOffers.some((o) => o.extra_store === true),
        platform: source?.is_platform === true,
      },
      programmes: ctx.programmes.map((p) => ({
        ...p,
        countries: inScope(p.countries),
        main_in: inScope(p.main_in),
      })),
      main_link: mainId ? this.mainLinkInfo(brand, country, mainId) : null,
      customer_rate:
        views.find((v) => v.offer_id === mainId)?.highest_rate ?? null,
      link_suggestions: this.suggestions(ctx),
      countries_without_main: ctx.visible.filter(
        (c) =>
          !ctx.mainByCountry.get(c) &&
          serving(views, c).filter((v) => v.state === 'live').length > 1,
      ),
    };
  }

  /**
   * The suggested main link (#2879) for this tab's country, or for every
   * visible country on the All tab, wherever the brand has two or more links
   * to choose from. Read-only: switching stays the admin's "Make main link".
   */
  private suggestions(ctx: PageContext): LinkSuggestion[] {
    const byId = new Map(ctx.allOffers.map((o) => [idOf(o), o]));
    const countries = ctx.country === ALL_VIEW ? ctx.visible : [ctx.country];
    return countries
      .map((c) => ({ country: c, links: serving(ctx.views, c) }))
      .filter(({ links }) => links.length > 1)
      .map(({ country, links }) =>
        suggestMainLink({
          country,
          links,
          currentMainId: ctx.mainByCountry.get(country) ?? null,
          healthOf: (id) => byId.get(id) ?? {},
        }),
      );
  }

  private tabs(ctx: PageContext) {
    return [
      ...(ctx.isHq ? [{ code: ALL_VIEW, count: ctx.views.length }] : []),
      ...ctx.visible.map((c) => ({
        code: c,
        count: serving(ctx.views, c).length,
      })),
    ];
  }

  private mainLinkInfo(brand: PageBrand, view: string, mainId: string) {
    const own = view === ALL_VIEW ? null : storedMain(brand, view);
    const all = storedMain(brand, ALL_VIEW);
    const picked =
      own && String(own.offer_id) === mainId
        ? { entry: own, on: 'country' as const }
        : all && String(all.offer_id) === mainId
          ? { entry: all, on: 'all' as const }
          : null;
    return {
      offer_id: mainId,
      set_by: picked?.entry.set_by ?? null,
      set_at: picked?.entry.set_at
        ? new Date(picked.entry.set_at).toISOString()
        : null,
      picked_on: picked?.on ?? ('auto' as const),
    };
  }

  private brandRow(
    brand: PageBrand,
    members: PageOffer[],
    country: string,
  ): BrandListRow {
    const views = members.map((o) => programmeView(o));
    const mainId = effectiveMainLinkId(views, ...pickedIds(brand, country));
    const ordered = orderProgrammes(views, mainId);
    const main = ordered.find((p) => p.is_main) ?? null;
    const mainOffer = members.find((o) => idOf(o) === mainId);
    return {
      kind: 'brand',
      brand_id: String(brand._id),
      offer_id: null,
      name: text(brand.brand_name) || ordered[0]?.name || '',
      category: displayCategory(mainOffer ?? members[0]),
      logo: pageMedia(brand, mainOffer ?? members[0]).logo,
      programmes: ordered.map(({ offer_id, name, partner, state }) => ({
        offer_id,
        name,
        partner,
        state,
      })),
      main_link: main ? { offer_id: main.offer_id, name: main.name } : null,
      customer_rate: main?.highest_rate ?? null,
      status: ordered.some((p) => p.state === 'live') ? 'live' : 'inactive',
      worldwide: ordered.every((p) => p.is_worldwide),
    };
  }

  private looseRow(offer: PageOffer, brand?: PageBrand): BrandListRow {
    const view = programmeView(offer);
    const live = view.state === 'live';
    return {
      kind: 'programme',
      brand_id: brand ? String(brand._id) : null,
      offer_id: view.offer_id,
      name:
        text(brand?.brand_name) || text(offer.offer_name_display) || view.name,
      category: displayCategory(offer),
      logo: pageMedia(brand ?? {}, offer).logo,
      programmes: [
        {
          offer_id: view.offer_id,
          name: view.name,
          partner: view.partner,
          state: view.state,
        },
      ],
      main_link: live ? { offer_id: view.offer_id, name: view.name } : null,
      customer_rate: live ? view.highest_rate : null,
      status: live ? 'live' : 'inactive',
      worldwide: view.is_worldwide,
    };
  }
}
