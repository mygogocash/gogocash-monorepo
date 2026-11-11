import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { ClientSession, Connection, Model, Types } from 'mongoose';
import {
  FLASH_SALE_MAX_WINDOW_HOURS,
  FLASH_SALE_MIN_WINDOW_HOURS,
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  parseIso2,
  parseIsoInstantMs,
  validateFlashSaleWindow,
  validateFlashSaleAppearance,
  normalizeFlashSaleAppearance,
  type FlashSaleAppearance,
  type FlashSaleAdminCampaign,
  type FlashSaleAdminListResponse,
  type FlashSaleRefKind,
  type FlashSaleWindowInvalidReason,
} from '@gogocash/contracts';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  activityGeoMetadata,
  assertCanMutateGlobal,
  assertInScope,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { CountriesService } from 'src/countries/countries.service';
import { passesShopDetailGate } from 'src/offer/home-feed-parent-gate';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { countryEligibilityClause } from 'src/utils/country';

import { FlashSaleService } from './flash-sale.service';
import { objectIdHex } from './flash-sale-items';
import type { FlashSaleCampaignDto } from './dto/flash-sale-campaign.dto';
import { FlashSaleCampaignRecord } from './schemas/flash-sale-campaign.schema';
import { FlashSaleMarketLock } from './schemas/flash-sale-market-lock.schema';

/** Bounds the admin list; a market sees a handful of campaigns a month. */
const ADMIN_LIST_LIMIT = 200;
const ENTITY_TYPE = 'flash_sale_campaign';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

const WINDOW_MESSAGES: Record<FlashSaleWindowInvalidReason, string> = {
  invalid_starts_at:
    'startsAt must be an ISO-8601 time with a Z or ±hh:mm offset, for example 2026-10-01T18:00:00+07:00.',
  invalid_ends_at:
    'endsAt must be an ISO-8601 time with a Z or ±hh:mm offset, for example 2026-10-01T21:00:00+07:00.',
  window_too_short: `A Flash Sale must run for at least ${FLASH_SALE_MIN_WINDOW_HOURS} hour, and endsAt must be after startsAt.`,
  window_too_long: `A Flash Sale can run for at most ${FLASH_SALE_MAX_WINDOW_HOURS} hours.`,
  too_few_items: 'Add at least 1 coupon or brand.',
  too_many_items: `A Flash Sale can list at most ${FLASH_SALE_MAX_ITEMS} items.`,
  invalid_item: 'Each item needs a kind (coupon or offer) and a record id.',
  duplicate_item: 'Each coupon or brand can appear only once.',
};

type StoredCampaign = {
  appearance?: unknown;
  _id: unknown;
  market?: unknown;
  title?: unknown;
  subtitle?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  enabled?: unknown;
  items?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
};

type PreparedCampaign = {
  appearance?: FlashSaleAppearance | null;
  market: string;
  title: string;
  subtitle: string | null;
  starts_at: Date;
  ends_at: Date;
  enabled: boolean;
  items: { kind: FlashSaleRefKind; ref_id: Types.ObjectId; position: number }[];
};

function marketOf(doc: { market?: unknown }): string {
  return typeof doc.market === 'string' ? doc.market : '';
}

function isoOrEmpty(value: unknown): string {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value.toISOString()
    : '';
}

function storedItems(
  items: unknown,
): { kind: FlashSaleRefKind; refId: string }[] {
  if (!Array.isArray(items)) return [];
  return [...items]
    .map((raw: unknown, index) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const position = Number(item.position);
      return {
        kind: item.kind as FlashSaleRefKind,
        refId: objectIdHex(item.ref_id) ?? '',
        order: Number.isFinite(position) ? position : index,
      };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ kind, refId }) => ({ kind, refId }));
}

/** Storage row -> admin wire shape (camelCase, instants with `Z`). */
function toAdminCampaign(doc: StoredCampaign): FlashSaleAdminCampaign {
  return {
    ...(doc.appearance !== undefined
      ? { appearance: normalizeFlashSaleAppearance(doc.appearance) }
      : {}),
    id: objectIdHex(doc._id) ?? '',
    market: marketOf(doc),
    title: typeof doc.title === 'string' ? doc.title : '',
    subtitle:
      typeof doc.subtitle === 'string' && doc.subtitle ? doc.subtitle : null,
    startsAt: isoOrEmpty(doc.starts_at),
    endsAt: isoOrEmpty(doc.ends_at),
    enabled: doc.enabled === true,
    items: storedItems(doc.items),
    createdAt: isoOrEmpty(doc.createdAt),
    updatedAt: isoOrEmpty(doc.updatedAt),
  };
}

/** Audit snapshot: identifiers, window and counts only (no URLs or codes). */
function windowMetadata(doc: {
  market?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  enabled?: unknown;
  items?: unknown;
}) {
  return {
    market: marketOf(doc),
    starts_at: isoOrEmpty(doc.starts_at),
    ends_at: isoOrEmpty(doc.ends_at),
    enabled: doc.enabled === true,
    item_count: Array.isArray(doc.items) ? doc.items.length : 0,
  };
}

function requireCampaignId(id: string): Types.ObjectId {
  if (typeof id !== 'string' || !OBJECT_ID_HEX.test(id)) {
    throw new BadRequestException(
      'The Flash Sale id you provided is not valid.',
    );
  }
  return new Types.ObjectId(id);
}

/**
 * Admin CRUD for Flash Sale campaigns (`/admin/flash-sales`, plan D10).
 *
 * Every write validates the whole campaign (registered market, title and
 * subtitle length, an explicit-offset window of 1-48 h, 1-12 unique refs that
 * resolve to brand-linked rows selling in the market, no overlap with another
 * enabled campaign in the market), then stores it and its admin activity row
 * in one transaction, so no campaign change exists without its forensic
 * record. Writes follow the banner surfaces' geo rule: HQ or region leads
 * only, and only inside their markets.
 *
 * Concurrency: enabled saves are serialised per market through the market's
 * lock row (`flash_sale_market_locks`), so two admins saving overlapping
 * campaigns at once cannot both commit. Update and delete read the campaign
 * they scope-check inside the write transaction and bind the write to its
 * market, so a campaign moved out of an admin's scope mid-request is never
 * overwritten or deleted by that admin.
 */
@Injectable()
export class FlashSaleAdminService {
  constructor(
    @InjectModel(FlashSaleCampaignRecord.name)
    private readonly campaignModel: Model<FlashSaleCampaignRecord>,
    @InjectModel(Coupon.name)
    private readonly couponModel: Model<Coupon>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(FlashSaleMarketLock.name)
    private readonly lockModel: Model<FlashSaleMarketLock>,
    @InjectConnection()
    private readonly connection: Connection,
    private readonly activity: AdminActivityService,
    private readonly countries: CountriesService,
    private readonly publicFlashSale: FlashSaleService,
  ) {}

  async list(
    market: string | undefined,
    access: AdminGeoAccess,
  ): Promise<FlashSaleAdminListResponse> {
    const filter: Record<string, unknown> = {};
    if (market !== undefined && market.trim() !== '') {
      const code = parseIso2(market);
      if (!code) {
        throw new BadRequestException(
          'market must be a two-letter country code.',
        );
      }
      if (
        !isHqCountrySet(access.countrySet) &&
        !access.countrySet.includes(code)
      ) {
        return { campaigns: [] };
      }
      filter.market = code;
    } else if (!isHqCountrySet(access.countrySet)) {
      if (access.countrySet.length === 0) return { campaigns: [] };
      filter.market = mongoose.trusted({ $in: [...access.countrySet] });
    }

    const rows = (await this.campaignModel
      .find(filter)
      .sort({ starts_at: -1, _id: -1 })
      .limit(ADMIN_LIST_LIMIT)
      .lean()
      .exec()) as StoredCampaign[];
    return { campaigns: rows.map(toAdminCampaign) };
  }

  async create(
    dto: FlashSaleCampaignDto,
    actor: AdminActor,
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<FlashSaleAdminCampaign> {
    const campaign = await this.prepare(dto, access, now);
    await this.provisionMarketLock(campaign);

    const saved = await this.inTransaction(async (session) => {
      await this.assertNoOverlap(campaign, session);
      const [created] = await this.campaignModel.create(
        [{ ...campaign, created_by: actor.id, updated_by: actor.id }],
        { session },
      );
      const row = created.toObject() as unknown as StoredCampaign;
      await this.activity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'flash_sale.created',
          entity_type: ENTITY_TYPE,
          entity_id: objectIdHex(row._id) ?? '',
          summary: `Created Flash Sale "${campaign.title}" for ${campaign.market}`,
          metadata: {
            ...windowMetadata(campaign),
            ...activityGeoMetadata([campaign.market], access),
          },
        },
        session,
      );
      return row;
    });

    this.publicFlashSale.invalidate(campaign.market);
    return toAdminCampaign(saved);
  }

  async update(
    id: string,
    dto: FlashSaleCampaignDto,
    actor: AdminActor,
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<FlashSaleAdminCampaign> {
    const campaignId = requireCampaignId(id);
    const campaign = await this.prepare(dto, access, now);
    await this.provisionMarketLock(campaign);

    const { saved, existing } = await this.inTransaction(async (session) => {
      const current = await this.findExisting(campaignId, access, session);
      await this.assertNoOverlap(campaign, session, campaignId);
      const row = (await this.campaignModel
        .findOneAndUpdate(
          // Bound to the market the scope check just read.
          { _id: campaignId, market: marketOf(current) },
          { $set: { ...campaign, updated_by: actor.id } },
          { session, returnDocument: 'after', runValidators: true },
        )
        .lean()
        .exec()) as StoredCampaign | null;
      if (!row) throw new NotFoundException('Flash Sale not found.');
      await this.activity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'flash_sale.updated',
          entity_type: ENTITY_TYPE,
          entity_id: campaignId.toHexString(),
          summary: `Updated Flash Sale "${campaign.title}" for ${campaign.market}`,
          // Geo metadata last: a campaign moved between markets is listed
          // under both, so each country's activity view can see the move.
          metadata: {
            ...windowMetadata(campaign),
            previous: windowMetadata(current),
            ...activityGeoMetadata(
              [...new Set([marketOf(current), campaign.market])],
              access,
            ),
          },
        },
        session,
      );
      return { saved: row, existing: current };
    });

    this.publicFlashSale.invalidate(marketOf(existing));
    this.publicFlashSale.invalidate(campaign.market);
    return toAdminCampaign(saved);
  }

  async remove(
    id: string,
    actor: AdminActor,
    access: AdminGeoAccess,
  ): Promise<{ id: string; deleted: true }> {
    const campaignId = requireCampaignId(id);

    const market = await this.inTransaction(async (session) => {
      const existing = await this.findExisting(campaignId, access, session);
      const storedMarket = marketOf(existing);
      const title = typeof existing.title === 'string' ? existing.title : '';
      const { deletedCount } = await this.campaignModel
        // Bound to the market the scope check just read.
        .deleteOne({ _id: campaignId, market: storedMarket }, { session })
        .exec();
      if (deletedCount === 0) {
        throw new NotFoundException('Flash Sale not found.');
      }
      await this.activity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'flash_sale.deleted',
          entity_type: ENTITY_TYPE,
          entity_id: campaignId.toHexString(),
          summary: `Deleted Flash Sale "${title}" for ${storedMarket}`,
          metadata: {
            ...windowMetadata(existing),
            ...activityGeoMetadata([storedMarket], access),
          },
        },
        session,
      );
      return storedMarket;
    });

    this.publicFlashSale.invalidate(market);
    return { id: campaignId.toHexString(), deleted: true };
  }

  /**
   * The stored campaign, scope-checked. Runs inside the write transaction, so
   * the market it checks is the market the write is bound to.
   */
  private async findExisting(
    campaignId: Types.ObjectId,
    access: AdminGeoAccess,
    session: ClientSession,
  ): Promise<StoredCampaign> {
    const existing = (await this.campaignModel
      .findById(campaignId)
      .session(session)
      .lean()
      .exec()) as StoredCampaign | null;
    if (!existing) throw new NotFoundException('Flash Sale not found.');
    assertCanMutateGlobal(access);
    assertInScope([marketOf(existing)], access.countrySet);
    return existing;
  }

  /** Every write rule except overlap, which runs inside the transaction. */
  private async prepare(
    dto: FlashSaleCampaignDto,
    access: AdminGeoAccess,
    now: Date,
  ): Promise<PreparedCampaign> {
    const market = await this.countries.assertRegistered(dto.market);
    assertCanMutateGlobal(access);
    assertInScope([market], access.countrySet);

    const appearanceCheck = validateFlashSaleAppearance(dto.appearance);
    if (appearanceCheck.ok === false)
      throw new BadRequestException(appearanceCheck.message);

    const title = typeof dto.title === 'string' ? dto.title.trim() : '';
    if (!title) throw new BadRequestException('A title is required.');
    if (title.length > FLASH_SALE_TITLE_MAX_LENGTH) {
      throw new BadRequestException(
        `The title can be at most ${FLASH_SALE_TITLE_MAX_LENGTH} characters.`,
      );
    }
    const subtitle =
      typeof dto.subtitle === 'string' && dto.subtitle.trim()
        ? dto.subtitle.trim()
        : null;
    if (subtitle && subtitle.length > FLASH_SALE_SUBTITLE_MAX_LENGTH) {
      throw new BadRequestException(
        `The subtitle can be at most ${FLASH_SALE_SUBTITLE_MAX_LENGTH} characters.`,
      );
    }

    // Ids are hex: compare case-insensitively so "AB…" and "ab…" count as one.
    const items = (Array.isArray(dto.items) ? dto.items : []).map((item) => ({
      kind: item?.kind,
      refId:
        typeof item?.refId === 'string'
          ? item.refId.trim().toLowerCase()
          : item?.refId,
    }));
    const verdict = validateFlashSaleWindow({
      startsAt: dto.startsAt,
      endsAt: dto.endsAt,
      items,
    });
    // `in` narrows the union under this workspace's strictNullChecks:false,
    // where `!verdict.ok` does not.
    if ('reason' in verdict) {
      throw new BadRequestException(WINDOW_MESSAGES[verdict.reason]);
    }
    const refs = items.map((item, position) => {
      if (!OBJECT_ID_HEX.test(String(item.refId))) {
        throw new BadRequestException(WINDOW_MESSAGES.invalid_item);
      }
      return {
        kind: item.kind as FlashSaleRefKind,
        ref_id: new Types.ObjectId(String(item.refId)),
        position,
      };
    });

    const startsAt = new Date(parseIsoInstantMs(dto.startsAt) as number);
    const endsAt = new Date(parseIsoInstantMs(dto.endsAt) as number);
    if (dto.enabled === true && endsAt.getTime() <= now.getTime()) {
      throw new BadRequestException(
        'An enabled Flash Sale must end in the future. Change the dates or save it disabled.',
      );
    }

    await this.assertBrandLinkedRefs(refs, market);

    return {
      market,
      title,
      subtitle,
      ...(dto.appearance !== undefined ? { appearance: dto.appearance } : {}),
      starts_at: startsAt,
      ends_at: endsAt,
      enabled: dto.enabled === true,
      items: refs,
    };
  }

  /**
   * Every coupon must be a live (not archived) row with a parent offer, and
   * every brand — picked directly or as a coupon's parent — must sell in the
   * market and have a shop page (`passesShopDetailGate`: not manual, mint ids
   * mapped). The public read drops a brand that fails the gate, so saving one
   * would leave an enabled campaign that shows members nothing. The gate
   * fields are fixed per brand, so checking them at save is stable. Liveness
   * windows are NOT required here (a campaign may be scheduled before a
   * coupon opens); the public read re-checks them.
   */
  private async assertBrandLinkedRefs(
    refs: PreparedCampaign['items'],
    market: string,
  ): Promise<void> {
    const marketClause = countryEligibilityClause(market);
    if (!marketClause) {
      throw new BadRequestException(
        'market must be a two-letter country code.',
      );
    }

    const couponIds = refs
      .filter((ref) => ref.kind === 'coupon')
      .map((ref) => ref.ref_id);
    const parentOf = new Map<string, string>();
    if (couponIds.length > 0) {
      const coupons = (await this.couponModel
        .find({
          _id: mongoose.trusted({ $in: couponIds }),
          archived_at: mongoose.trusted({ $exists: false }),
        })
        .select('_id offer_id')
        .lean()
        .exec()) as unknown as { _id: unknown; offer_id?: unknown }[];
      const found = new Map(
        coupons.map((coupon) => [objectIdHex(coupon._id), coupon]),
      );
      for (const id of couponIds) {
        const hex = id.toHexString();
        const coupon = found.get(hex);
        if (!coupon) {
          throw new BadRequestException(
            `Coupon ${hex} was not found or is archived.`,
          );
        }
        const parent = objectIdHex(coupon.offer_id);
        if (!parent) {
          throw new BadRequestException(
            `Coupon ${hex} is not linked to a brand, so it has no shop page to open.`,
          );
        }
        parentOf.set(hex, parent);
      }
    }

    const brandIds = refs
      .filter((ref) => ref.kind === 'offer')
      .map((ref) => ref.ref_id.toHexString());
    const wanted = [...new Set([...parentOf.values(), ...brandIds])];
    const offers = (await this.offerModel
      .find({
        _id: mongoose.trusted({
          $in: wanted.map((hex) => new Types.ObjectId(hex)),
        }),
        $and: [marketClause],
      })
      .select('_id source offer_id merchant_id')
      .lean()
      .exec()) as unknown as ({ _id: unknown } & Record<string, unknown>)[];
    const inMarket = new Map(
      offers.map((offer) => [objectIdHex(offer._id), offer]),
    );

    for (const [coupon, parent] of parentOf) {
      if (!inMarket.has(parent)) {
        throw new BadRequestException(
          `Coupon ${coupon} belongs to a brand that is not available in ${market}.`,
        );
      }
    }
    for (const brand of brandIds) {
      if (!inMarket.has(brand)) {
        throw new BadRequestException(
          `Brand ${brand} was not found or is not available in ${market}.`,
        );
      }
    }
    const hasShopPage = (id: string): boolean => {
      const offer = inMarket.get(id);
      return offer !== undefined && passesShopDetailGate(offer);
    };
    for (const [coupon, parent] of parentOf) {
      if (!hasShopPage(parent)) {
        throw new BadRequestException(
          `Coupon ${coupon} belongs to a brand with no shop page in the app, so it cannot be in a Flash Sale.`,
        );
      }
    }
    for (const brand of brandIds) {
      if (!hasShopPage(brand)) {
        throw new BadRequestException(
          `Brand ${brand} has no shop page in the app, so it cannot be in a Flash Sale.`,
        );
      }
    }
  }

  /**
   * Makes sure the market's lock row exists before the transaction starts, so
   * the bump inside it is always an update of an existing document. Two
   * first-ever saves inserting the same new row inside transactions could
   * fail on the unique `_id` instead of raising the retryable write conflict.
   */
  private async provisionMarketLock(campaign: PreparedCampaign): Promise<void> {
    if (!campaign.enabled) return;
    await this.lockModel
      .updateOne(
        { _id: campaign.market },
        { $setOnInsert: { rev: 0 } },
        { upsert: true },
      )
      .exec();
  }

  /**
   * One enabled campaign per market at a time, over half-open windows.
   *
   * The read alone is not enough: two transactions saving different campaigns
   * would each see no clash. Bumping the market's lock row first makes every
   * enabled save in the market write one shared document, so the later
   * transaction hits a write conflict, `withTransaction` retries it, and the
   * retry reads the committed campaign and answers 409.
   */
  private async assertNoOverlap(
    campaign: PreparedCampaign,
    session: ClientSession,
    excludeId?: Types.ObjectId,
  ): Promise<void> {
    if (!campaign.enabled) return;
    await this.lockModel
      .updateOne(
        { _id: campaign.market },
        { $inc: { rev: 1 } },
        { session, upsert: true },
      )
      .exec();
    const clash = (await this.campaignModel
      .findOne({
        market: campaign.market,
        enabled: true,
        starts_at: mongoose.trusted({ $lt: campaign.ends_at }),
        ends_at: mongoose.trusted({ $gt: campaign.starts_at }),
        ...(excludeId ? { _id: mongoose.trusted({ $ne: excludeId }) } : {}),
      })
      .select('_id title starts_at ends_at')
      .session(session)
      .lean()
      .exec()) as StoredCampaign | null;
    if (clash) {
      const title =
        typeof clash.title === 'string' ? clash.title : 'another campaign';
      throw new ConflictException(
        `This window overlaps "${title}" (${isoOrEmpty(clash.starts_at)} to ${isoOrEmpty(clash.ends_at)}) in ${campaign.market}. Only one Flash Sale can be enabled at a time in a market: change the dates or disable one.`,
      );
    }
  }

  private async inTransaction<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }
}
