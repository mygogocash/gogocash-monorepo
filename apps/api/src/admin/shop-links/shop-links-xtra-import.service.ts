import mongoose from 'mongoose';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type {
  AnyBulkWriteOperation,
  ClientSession,
  Connection,
  Model,
} from 'mongoose';

import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { countryExactMatchRegex } from 'src/utils/country';

import type { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  activityGeoMetadata,
  assertInScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import type {
  ApplyXtraImportDto,
  PreviewXtraImportDto,
} from './dto/shop-links.dto';
import { ShopLink } from './schemas/shop-link.schema';
import {
  SHOP_LINK_INDEXES_NOT_READY,
  shopLinkUniqueIndexesReady,
} from './shop-link-index.migration';
import {
  planXtraImport,
  type ExistingShopLink,
  type XtraImportPlan,
  type XtraImportProgramme,
  type XtraImportSkipReason,
  type XtraShopSource,
} from './shop-link-xtra-import.plan';
import { marketplaceHost } from './shop-link.rules';

/** Rows listed per bucket in a preview; the counts always cover every row. */
const PREVIEW_LIST_LIMIT = 500;

const PROGRAMME_FIELDS =
  'offer_name offer_name_display source countries countries_iso is_global merchant_domains disabled status partner_availability cashback_allowed';

const EXISTING_FIELDS =
  'source involve_shop_id shop_key shop_name shop_url offer_id cashback_rate logo_url xtra_valid_from xtra_valid_until admin_edited_at';

const SOURCE_FIELDS =
  'shopId shopName shopLink shopImage cashbackRate periodStart periodEnd offerId';

const CHANGED_DURING_IMPORT =
  'A shop changed while the import was running, so nothing was imported. Preview again.';

export type XtraImportPreview = {
  country: string;
  counts: { create: number; update: number; skip: number };
  skipped_by_reason: Partial<Record<XtraImportSkipReason, number>>;
  create: Array<{
    involve_shop_id: number;
    shop_name: string;
    shop_url: string;
    cashback_rate: number;
    xtra_valid_until: string | null;
  }>;
  update: Array<{
    id: string;
    involve_shop_id: number;
    shop_name: string;
    fields: string[];
  }>;
  skip: Array<{
    involve_shop_id: number;
    shop_name: string;
    reason: XtraImportSkipReason;
    detail: string;
  }>;
  /** True when a list above was cut at the preview limit. */
  truncated: boolean;
  plan_hash: string;
};

export type XtraImportResult = {
  country: string;
  created: number;
  updated: number;
  skipped: number;
  plan_hash: string;
};

function isDuplicateKey(error: unknown): boolean {
  const e = error as { code?: unknown; writeErrors?: unknown };
  if (e?.code === 11000) return true;
  const raw = e?.writeErrors;
  const writeErrors = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return writeErrors.some(
    (w: { code?: unknown; err?: { code?: unknown } }) =>
      (w?.code ?? w?.err?.code) === 11000,
  );
}

function skippedByReason(
  plan: XtraImportPlan,
): Partial<Record<XtraImportSkipReason, number>> {
  const out: Partial<Record<XtraImportSkipReason, number>> = {};
  for (const row of plan.skip) out[row.reason] = (out[row.reason] ?? 0) + 1;
  return out;
}

/**
 * #2835 — import Commissions Xtra shops (`involve_shops`, synced nightly) into
 * the admin-owned `shop_links` collection.
 *
 * - Preview writes nothing and returns the plan with a `plan_hash`.
 * - Apply needs `confirm: true` and the `plan_hash` of the preview. It rebuilds
 *   the plan and refuses if the hash differs, so what is written is exactly
 *   what the admin saw.
 * - The writes and the activity entry commit together in one transaction. A
 *   row that changes during the import (an admin edit, or a parallel import
 *   adding the same shop) aborts the whole import with a 409 instead of being
 *   overwritten or duplicated.
 * - Running it again is safe: rows already imported and unchanged are skipped.
 */
@Injectable()
export class ShopLinksXtraImportService {
  /** Once the unique indexes are seen, they stay (the migration never drops them). */
  private uniqueIndexesReady = false;

  constructor(
    @InjectModel(ShopLink.name)
    private readonly shopLinkModel: Model<ShopLink>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(InvolveShop.name)
    private readonly involveShopModel: Model<InvolveShop>,
    private readonly activity: AdminActivityService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async preview(
    dto: PreviewXtraImportDto,
    access: AdminGeoAccess,
  ): Promise<XtraImportPreview> {
    return this.previewOf(await this.plan(dto.country, access));
  }

  async apply(
    dto: ApplyXtraImportDto,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<XtraImportResult> {
    if (dto.confirm !== true) {
      throw new BadRequestException('Confirm the import to apply it.');
    }
    const plan = await this.plan(dto.country, access);
    // The unique indexes are what stop two concurrent imports adding one
    // shop twice; `autoIndex` is off, so they exist only after the migration.
    await this.assertUniqueIndexesReady();
    if (plan.plan_hash !== dto.plan_hash) {
      throw new ConflictException(
        'The Xtra shops or the shop list changed since the preview. Preview again before importing.',
      );
    }

    const result: XtraImportResult = {
      country: plan.country,
      created: plan.create.length,
      updated: plan.update.length,
      skipped: plan.skip.length,
      plan_hash: plan.plan_hash,
    };

    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      await session.withTransaction(async () => {
        await this.write(plan, actor, session!);
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'shop_link.xtra_imported',
            entity_type: 'shop_link',
            entity_id: `xtra_import:${plan.country}`,
            summary: `Imported Xtra shops for ${plan.country}: ${result.created} added (off), ${result.updated} updated, ${result.skipped} skipped`,
            metadata: {
              ...activityGeoMetadata([plan.country], access),
              plan_hash: plan.plan_hash,
              created: result.created,
              updated: result.updated,
              skipped: result.skipped,
              skipped_by_reason: skippedByReason(plan),
            },
          },
          session!,
        );
      });
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException(CHANGED_DURING_IMPORT);
      }
      throw error;
    } finally {
      await session?.endSession();
    }
    return result;
  }

  private async assertUniqueIndexesReady(): Promise<void> {
    if (this.uniqueIndexesReady) return;
    if (!(await shopLinkUniqueIndexesReady(this.shopLinkModel.collection))) {
      throw new ServiceUnavailableException(SHOP_LINK_INDEXES_NOT_READY);
    }
    this.uniqueIndexesReady = true;
  }

  /** Every planned write, or none: a row that moved aborts the transaction. */
  private async write(
    plan: XtraImportPlan,
    actor: AdminActor,
    session: ClientSession,
  ): Promise<void> {
    const now = new Date();
    const ops: AnyBulkWriteOperation<ShopLink>[] = [
      ...plan.create.map((row): AnyBulkWriteOperation<ShopLink> => ({
        insertOne: {
          document: {
            ...row,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            country: plan.country,
            source: 'involve_xtra',
            enabled: false,
            admin_edited_at: null,
            imported_at: now,
            created_by: actor.id,
            updated_by: actor.id,
          } as unknown as ShopLink,
        },
      })),
      ...plan.update.map((row): AnyBulkWriteOperation<ShopLink> => ({
        updateOne: {
          // Re-checked at write time: still imported, still not edited by
          // an admin, whatever happened since the plan was read.
          filter: {
            _id: row.id,
            source: 'involve_xtra',
            admin_edited_at: null,
          },
          update: mongoose.trusted({
            $set: { ...row.set, imported_at: now, updated_by: actor.id },
          }),
        },
      })),
    ];
    if (!ops.length) return;

    const written = (await this.shopLinkModel.bulkWrite(ops, {
      ordered: true,
      session,
    })) as unknown as { insertedCount?: number; matchedCount?: number };
    if (
      Number(written.insertedCount ?? 0) !== plan.create.length ||
      Number(written.matchedCount ?? 0) !== plan.update.length
    ) {
      throw new ConflictException(CHANGED_DURING_IMPORT);
    }
  }

  private async plan(
    rawCountry: string,
    access: AdminGeoAccess,
  ): Promise<XtraImportPlan> {
    const country = rawCountry.trim().toUpperCase();
    assertInScope([country], access.countrySet);
    if (!marketplaceHost('shopee', country)) {
      throw new BadRequestException(`Shopee has no site for ${country}.`);
    }
    const countryRegex = countryExactMatchRegex(country);
    if (!countryRegex) {
      throw new BadRequestException(`Unknown country ${country}.`);
    }

    const [sources, existing] = await Promise.all([
      this.involveShopModel
        .find(
          {
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            active: true,
            country: new RegExp(countryRegex, 'i'),
          },
          SOURCE_FIELDS,
        )
        .lean() as unknown as Promise<XtraShopSource[]>,
      // A shop link's key is on the country's own site, so every row that can
      // collide with an imported shop is a Shopee row in this country.
      this.shopLinkModel
        .find({ marketplace: 'shopee', country }, EXISTING_FIELDS)
        .lean() as unknown as Promise<ExistingShopLink[]>,
    ]);

    const offerIds = [
      ...new Set(
        sources
          .map((s) => (s.offerId ? String(s.offerId) : ''))
          .filter(Boolean),
      ),
    ];
    const programmes = offerIds.length
      ? ((await this.offerModel
          .find({ _id: mongoose.trusted({ $in: offerIds }) }, PROGRAMME_FIELDS)
          .lean()) as unknown as XtraImportProgramme[])
      : [];

    return planXtraImport({
      country,
      sources,
      existing,
      programmes: new Map(programmes.map((p) => [String(p._id), p])),
      now: new Date(),
    });
  }

  private previewOf(plan: XtraImportPlan): XtraImportPreview {
    const truncated =
      plan.create.length > PREVIEW_LIST_LIMIT ||
      plan.update.length > PREVIEW_LIST_LIMIT ||
      plan.skip.length > PREVIEW_LIST_LIMIT;
    return {
      country: plan.country,
      counts: {
        create: plan.create.length,
        update: plan.update.length,
        skip: plan.skip.length,
      },
      skipped_by_reason: skippedByReason(plan),
      create: plan.create.slice(0, PREVIEW_LIST_LIMIT).map((row) => ({
        involve_shop_id: row.involve_shop_id,
        shop_name: row.shop_name,
        shop_url: row.shop_url,
        cashback_rate: row.cashback_rate,
        xtra_valid_until: row.xtra_valid_until?.toISOString() ?? null,
      })),
      update: plan.update.slice(0, PREVIEW_LIST_LIMIT).map((row) => ({
        id: String(row.id),
        involve_shop_id: row.involve_shop_id,
        shop_name: row.shop_name,
        fields: row.fields,
      })),
      skip: plan.skip.slice(0, PREVIEW_LIST_LIMIT),
      truncated,
      plan_hash: plan.plan_hash,
    };
  }
}
