import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { isValidObjectId, Model, Types } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  partnerLabel,
  programmeState,
  type ProgrammeState,
} from '../brand-pages/brand-page.util';
import {
  activityGeoMetadata,
  assertInScope,
  isHqCountrySet,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import type {
  CreateShopLinkDto,
  ListShopLinksQueryDto,
  ShopLinkProgrammesQueryDto,
  UpdateShopLinkDto,
} from './dto/shop-links.dto';
import { ShopLink, type ShopLinkSource } from './schemas/shop-link.schema';
import {
  SHOP_LINK_INDEXES_NOT_READY,
  shopLinkUniqueIndexesReady,
} from './shop-link-index.migration';
import {
  marketplaceHost,
  parseShopUrl,
  programmeCoversShop,
  validateXtraWindow,
  type ProgrammeForShop,
  type ShopMarketplace,
} from './shop-link.rules';
import {
  SHOP_ORDER_WINDOW_DAYS,
  shopOrderCountsPipeline,
  shopeeThShopIdOf,
  type ShopOrderCounts,
} from './shop-link-order-counts';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
/** The Shops page's order count read gives up after this; the page then shows no counts. */
const ORDER_COUNTS_MAX_TIME_MS = 3_000;

const PROGRAMME_FIELDS =
  'offer_name offer_name_display source countries countries_iso is_global merchant_domains disabled status partner_availability cashback_allowed';

type StoredShopLink = {
  _id: Types.ObjectId;
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  shop_key?: string;
  offer_id: Types.ObjectId;
  cashback_rate: number;
  logo_url?: string | null;
  source: ShopLinkSource;
  xtra_valid_from?: Date | null;
  xtra_valid_until?: Date | null;
  enabled: boolean;
  createdAt?: Date;
  updatedAt?: Date;
};

type StoredProgramme = ProgrammeForShop & {
  _id: Types.ObjectId;
  offer_name_display?: unknown;
};

export type ShopLinkProgramme = {
  offer_id: string;
  name: string;
  partner: string;
};

export type ShopLinkView = {
  id: string;
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  cashback_rate: number;
  logo_url: string | null;
  programme: ShopLinkProgramme | null;
  source: ShopLinkSource;
  xtra_valid_from: string | null;
  xtra_valid_until: string | null;
  enabled: boolean;
  created_at: string | null;
  updated_at: string | null;
};

export type ShopLinkListResponse = {
  /** Each row adds its 30-day order counts (#2835). */
  data: (ShopLinkView & ShopOrderCounts)[];
  total: number;
  /** Of `total`, how many are switched on (ignores the name search). */
  on: number;
  page: number;
  limit: number;
  totalPages: number;
};

/** Editable fields, in the order they are logged. */
const FIELDS = [
  'shop_name',
  'marketplace',
  'country',
  'shop_url',
  'cashback_rate',
  'offer_id',
  'logo_url',
  'xtra_valid_from',
  'xtra_valid_until',
  'enabled',
] as const;

function positiveInt(value: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException('Xtra dates must be valid dates.');
  }
  return d;
}

function programmeName(p: StoredProgramme): string {
  const name = String(p.offer_name ?? '').trim();
  if (name) return name;
  const display = String(p.offer_name_display ?? '').trim();
  return display || String(p._id);
}

function programmeRef(
  p: StoredProgramme | undefined,
): ShopLinkProgramme | null {
  if (!p) return null;
  return {
    offer_id: String(p._id),
    name: programmeName(p),
    partner: partnerLabel(p.source),
  };
}

function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: unknown })?.code === 11000;
}

function checkLogo(value: string | null | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException('The logo must be an https image link.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new BadRequestException('The logo must be an https image link.');
  }
  return url.toString();
}

/**
 * #2835 — admin Shops page: shops inside Shopee / Lazada whose links earn the
 * direct-order commission. Admin-only; no customer surface reads these yet.
 */
@Injectable()
export class ShopLinksService {
  private readonly logger = new Logger(ShopLinksService.name);
  /** Once the unique index is seen, it stays (the migration never drops it). */
  private uniqueIndexesReady = false;

  constructor(
    @InjectModel(ShopLink.name)
    private readonly shopLinkModel: Model<ShopLink>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly activity: AdminActivityService,
    // #2835: read only, for the Shops list's 30-day order counts.
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {}

  /**
   * `autoIndex` is off, so the unique shop-key index exists only after
   * `migrate:shop-link-indexes`. Without it two saves of one shop would both
   * land, so writes refuse until it is there. Reads do not need it.
   */
  private async assertUniqueIndexesReady(): Promise<void> {
    if (this.uniqueIndexesReady) return;
    if (!(await shopLinkUniqueIndexesReady(this.shopLinkModel.collection))) {
      throw new ServiceUnavailableException(SHOP_LINK_INDEXES_NOT_READY);
    }
    this.uniqueIndexesReady = true;
  }

  async list(
    query: ListShopLinksQueryDto,
    access: AdminGeoAccess,
  ): Promise<ShopLinkListResponse> {
    const base: Record<string, unknown> = {};
    if (query.marketplace) base.marketplace = query.marketplace;
    if (query.country) {
      const country = query.country.trim().toUpperCase();
      assertInScope([country], access.countrySet);
      base.country = country;
    } else if (!isHqCountrySet(access.countrySet)) {
      base.country = mongoose.trusted({ $in: [...access.countrySet] });
    }
    if (query.enabled) base.enabled = query.enabled === 'true';

    const filter: Record<string, unknown> = { ...base };
    const search = query.search?.trim();
    if (search) {
      filter.shop_name = mongoose.trusted({
        $regex: escapeRegexLiteral(search),
        $options: 'i',
      });
    }

    const page = positiveInt(query.page, 1, 100_000);
    const limit = positiveInt(query.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const [rows, total, on] = await Promise.all([
      this.shopLinkModel
        .find(filter)
        .sort({ enabled: -1, shop_name: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean() as unknown as Promise<StoredShopLink[]>,
      this.shopLinkModel.countDocuments(filter),
      this.shopLinkModel.countDocuments({ ...base, enabled: true }),
    ]);

    const programmes = await this.programmesById(rows.map((r) => r.offer_id));
    const orderCounts = await this.orderCountsByShopId(rows);
    return {
      data: rows.map((row) => ({
        ...this.view(row, programmes.get(String(row.offer_id))),
        ...this.orderCountsFor(row, orderCounts),
      })),
      total,
      on,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async get(id: string, access: AdminGeoAccess): Promise<ShopLinkView> {
    const row = await this.load(id);
    assertInScope([row.country], access.countrySet);
    const programmes = await this.programmesById([row.offer_id]);
    return this.view(row, programmes.get(String(row.offer_id)));
  }

  /** Programmes that can carry a shop link for one brand in one country. */
  async programmes(
    query: ShopLinkProgrammesQueryDto,
    access: AdminGeoAccess,
  ): Promise<{
    data: Array<ShopLinkProgramme & { state: ProgrammeState }>;
  }> {
    const country = query.country.trim().toUpperCase();
    assertInScope([country], access.countrySet);
    const site = marketplaceHost(query.marketplace, country);
    if (!site) return { data: [] };
    const offers = (await this.offerModel
      .find(
        { merchant_domains: mongoose.trusted({ $exists: true, $ne: [] }) },
        PROGRAMME_FIELDS,
      )
      .lean()) as unknown as StoredProgramme[];
    const data = offers
      .filter((o) => programmeCoversShop(o, country, site).ok)
      .map((o) => ({ ...programmeRef(o)!, state: programmeState(o) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { data };
  }

  async create(
    dto: CreateShopLinkDto,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<ShopLinkView> {
    const country = dto.country.trim().toUpperCase();
    assertInScope([country], access.countrySet);
    await this.assertUniqueIndexesReady();
    const checked = await this.check({
      marketplace: dto.marketplace,
      country,
      shop_url: dto.shop_url,
      offer_id: dto.offer_id,
      logo_url: dto.logo_url ?? null,
      xtra_valid_from: toDate(dto.xtra_valid_from),
      xtra_valid_until: toDate(dto.xtra_valid_until),
    });

    let saved: StoredShopLink;
    try {
      const doc = await this.shopLinkModel.create({
        shop_name: dto.shop_name.trim(),
        marketplace: dto.marketplace,
        country,
        shop_url: checked.shop_url,
        shop_key: checked.shop_key,
        offer_id: checked.programme._id,
        cashback_rate: dto.cashback_rate,
        logo_url: checked.logo_url,
        source: 'admin',
        xtra_valid_from: checked.xtra_valid_from,
        xtra_valid_until: checked.xtra_valid_until,
        enabled: dto.enabled === true,
        created_by: actor.id,
        updated_by: actor.id,
      });
      saved = doc.toObject() as unknown as StoredShopLink;
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException('This shop is already on the list.');
      }
      throw error;
    }

    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'shop_link.created',
      entity_type: 'shop_link',
      entity_id: String(saved._id),
      summary: `Added shop ${saved.shop_name} (${saved.marketplace} ${saved.country}), ${saved.enabled ? 'on' : 'off'}`,
      metadata: {
        ...activityGeoMetadata([country], access),
        offer_id: String(checked.programme._id),
        cashback_rate: saved.cashback_rate,
        enabled: saved.enabled,
      },
    });
    return this.view(saved, checked.programme);
  }

  async update(
    id: string,
    dto: UpdateShopLinkDto,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<ShopLinkView> {
    const current = await this.load(id);
    assertInScope([current.country], access.countrySet);

    const changed = FIELDS.filter((field) => dto[field] !== undefined);
    if (!changed.length) throw new BadRequestException('Nothing to save.');
    await this.assertUniqueIndexesReady();

    const country = (dto.country ?? current.country).trim().toUpperCase();
    assertInScope([country], access.countrySet);
    const checked = await this.check({
      marketplace: dto.marketplace ?? current.marketplace,
      country,
      shop_url: dto.shop_url ?? current.shop_url,
      offer_id: dto.offer_id ?? String(current.offer_id),
      logo_url:
        dto.logo_url !== undefined ? dto.logo_url : (current.logo_url ?? null),
      xtra_valid_from:
        dto.xtra_valid_from !== undefined
          ? toDate(dto.xtra_valid_from)
          : (current.xtra_valid_from ?? null),
      xtra_valid_until:
        dto.xtra_valid_until !== undefined
          ? toDate(dto.xtra_valid_until)
          : (current.xtra_valid_until ?? null),
    });

    const set: Record<string, unknown> = { updated_by: actor.id };
    for (const field of changed) {
      switch (field) {
        case 'shop_name':
          set.shop_name = dto.shop_name!.trim();
          break;
        case 'country':
          set.country = country;
          break;
        case 'shop_url':
          break;
        case 'offer_id':
          set.offer_id = checked.programme._id;
          break;
        case 'logo_url':
          set.logo_url = checked.logo_url;
          break;
        case 'xtra_valid_from':
          set.xtra_valid_from = checked.xtra_valid_from;
          break;
        case 'xtra_valid_until':
          set.xtra_valid_until = checked.xtra_valid_until;
          break;
        default:
          set[field] = dto[field];
      }
    }
    // The link is re-checked whenever the brand, country or link changes;
    // store its clean form and key so the duplicate check stays true.
    if (checked.shop_key !== current.shop_key || dto.shop_url !== undefined) {
      set.shop_url = checked.shop_url;
      set.shop_key = checked.shop_key;
    }
    // An admin edit to an imported shop wins over the feed: once any field
    // but the on/off switch changes, the Xtra import leaves the row alone.
    if (
      current.source === 'involve_xtra' &&
      changed.some((field) => field !== 'enabled')
    ) {
      set.admin_edited_at = new Date();
    }

    let saved: StoredShopLink | null;
    try {
      saved = (await this.shopLinkModel
        .findOneAndUpdate(
          { _id: current._id },
          { $set: set },
          { returnDocument: 'after' },
        )
        .lean()) as unknown as StoredShopLink | null;
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException('This shop is already on the list.');
      }
      throw error;
    }
    if (!saved) throw new NotFoundException('Shop not found.');

    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'shop_link.updated',
      entity_type: 'shop_link',
      entity_id: String(saved._id),
      summary: `Changed ${changed.join(', ')} on shop ${saved.shop_name}`,
      metadata: {
        ...activityGeoMetadata(
          [...new Set([current.country, country])],
          access,
        ),
        fields: changed,
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
        ...(dto.cashback_rate !== undefined
          ? { cashback_rate: dto.cashback_rate }
          : {}),
      },
    });
    return this.view(saved, checked.programme);
  }

  private async load(id: string): Promise<StoredShopLink> {
    if (!isValidObjectId(id)) throw new BadRequestException('Invalid shop id.');
    const row = (await this.shopLinkModel
      .findById(id)
      .lean()) as unknown as StoredShopLink | null;
    if (!row) throw new NotFoundException('Shop not found.');
    return row;
  }

  /** Every rule a saved shop link must pass, checked on the whole record. */
  private async check(input: {
    marketplace: ShopMarketplace;
    country: string;
    shop_url: string;
    offer_id: string;
    logo_url: string | null;
    xtra_valid_from: Date | null;
    xtra_valid_until: Date | null;
  }) {
    const parsed = parseShopUrl(input.shop_url, input);
    if (!parsed.ok) throw new BadRequestException(parsed.reason);

    if (!isValidObjectId(input.offer_id)) {
      throw new BadRequestException('The programme was not found.');
    }
    const programme = (await this.offerModel
      .findById(input.offer_id)
      .select(PROGRAMME_FIELDS)
      .lean()) as unknown as StoredProgramme | null;
    if (!programme) {
      throw new BadRequestException('The programme was not found.');
    }
    const covers = programmeCoversShop(programme, input.country, parsed.host);
    if (!covers.ok) throw new BadRequestException(covers.reason);

    const logo_url = checkLogo(input.logo_url);
    const windowError = validateXtraWindow(
      input.xtra_valid_from,
      input.xtra_valid_until,
    );
    if (windowError) throw new BadRequestException(windowError);

    return {
      shop_url: parsed.url,
      shop_key: parsed.key,
      programme,
      logo_url,
      xtra_valid_from: input.xtra_valid_from,
      xtra_valid_until: input.xtra_valid_until,
    };
  }

  private async programmesById(
    ids: Types.ObjectId[],
  ): Promise<Map<string, StoredProgramme>> {
    const unique = [...new Set(ids.map(String))];
    if (!unique.length) return new Map();
    const offers = (await this.offerModel
      .find({ _id: mongoose.trusted({ $in: unique }) }, PROGRAMME_FIELDS)
      .lean()) as unknown as StoredProgramme[];
    return new Map(offers.map((o) => [String(o._id), o]));
  }

  /**
   * #2835 — one aggregate for the page: Shopee TH orders of the last 30 days
   * for every shop on the page whose link names its Shopee shop number.
   * Nothing is read when no link on the page does. The counts are extra
   * information: if the read fails or runs past ORDER_COUNTS_MAX_TIME_MS, the
   * page still lists its shops, with no counts (null). The log line carries the
   * error name and the server's one-word code name when it gives one, never the
   * message.
   */
  private async orderCountsByShopId(
    rows: StoredShopLink[],
  ): Promise<Map<string, { orders: number; same_shop_orders: number }> | null> {
    const shopIds = [
      ...new Set(
        rows
          .map((row) => shopeeThShopIdOf(row.shop_key))
          .filter((id): id is string => id !== null),
      ),
    ];
    if (!shopIds.length) return new Map();
    const since = new Date(
      Date.now() - SHOP_ORDER_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );
    let grouped: {
      _id: unknown;
      orders?: unknown;
      same_shop_orders?: unknown;
    }[];
    try {
      grouped = (await this.conversionModel.aggregate(
        shopOrderCountsPipeline(shopIds, since),
        { maxTimeMS: ORDER_COUNTS_MAX_TIME_MS },
      )) as unknown as typeof grouped;
    } catch (error) {
      // The server's codeName (for example MaxTimeMSExpired) tells a timeout
      // from other server errors; only a one-word code is logged, never the
      // message, which can name hosts.
      const codeName = (error as { codeName?: unknown } | null)?.codeName;
      const code =
        typeof codeName === 'string' && /^[A-Za-z]+$/.test(codeName)
          ? ` code=${codeName}`
          : '';
      this.logger.warn(
        `shop_link_order_counts_failed reason=${error instanceof Error ? error.name : 'unknown'}${code}`,
      );
      return null;
    }
    return new Map(
      grouped.map((group) => [
        String(group._id),
        {
          orders: Number(group.orders) || 0,
          same_shop_orders: Number(group.same_shop_orders) || 0,
        },
      ]),
    );
  }

  /**
   * A username link has no count (null), and neither does any link when the
   * count read failed (counts null); a numbered shop with no orders has 0.
   */
  private orderCountsFor(
    row: StoredShopLink,
    counts: Map<string, { orders: number; same_shop_orders: number }> | null,
  ): ShopOrderCounts {
    const shopId = shopeeThShopIdOf(row.shop_key);
    if (shopId === null || counts === null) {
      return { orders_30d: null, same_shop_orders_30d: null };
    }
    const found = counts.get(shopId);
    return {
      orders_30d: found?.orders ?? 0,
      same_shop_orders_30d: found?.same_shop_orders ?? 0,
    };
  }

  private view(
    row: StoredShopLink,
    programme: StoredProgramme | undefined,
  ): ShopLinkView {
    return {
      id: String(row._id),
      shop_name: row.shop_name,
      marketplace: row.marketplace,
      country: row.country,
      shop_url: row.shop_url,
      cashback_rate: row.cashback_rate,
      logo_url: row.logo_url ?? null,
      programme: programmeRef(programme),
      source: row.source,
      xtra_valid_from: iso(row.xtra_valid_from),
      xtra_valid_until: iso(row.xtra_valid_until),
      enabled: row.enabled === true,
      created_at: iso(row.createdAt),
      updated_at: iso(row.updatedAt),
    };
  }
}
