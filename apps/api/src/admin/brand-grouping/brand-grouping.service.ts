import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import mongoose, { ClientSession, Model, Types } from 'mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { toIso2Server } from 'src/utils/country';

import type { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from '../brand-pages/brand-page.util';
import {
  activityGeoMetadata,
  assertBrandMutable,
  assertInScope,
  assertOfferWritable,
  isHqCountrySet,
  tokensFromOffer,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import type {
  ApplyBrandGroupingDto,
  ListBrandGroupingsQueryDto,
  PreviewBrandGroupingDto,
} from './brand-grouping.dto';
import {
  planBrandGrouping,
  slugifyBrandName,
  type BrandGroupingPreview,
  type GroupingBrand,
  type GroupingOffer,
  type GroupingTarget,
} from './brand-grouping.plan';
import {
  BrandGrouping,
  type BrandGroupingBrandSnapshot,
  type BrandGroupingLink,
  type BrandGroupingUndoResult,
} from './brand-grouping.schema';
import { runInOneUnit, type Compensate } from './brand-grouping.unit';
import {
  duplicateHeldElsewhere,
  holdInvolveDuplicates,
  rowsSplitFromDuplicate,
  type InvolveRow,
} from './involve-duplicate';

/**
 * #5549 review: an Undo refused because it would split an Involve campaign
 * across two brands. Allowlisted in `FEATURE_ERROR_CODES`.
 */
const GROUPING_UNDO_SPLITS_CAMPAIGN = 'GROUPING_UNDO_SPLITS_CAMPAIGN';

// #5549: `offer_id` tells Involve's duplicate rows of one campaign apart.
const OFFER_FIELDS = `${BRAND_PAGE_OFFER_FIELDS} logo_asset banner_asset offer_id`;
const BRAND_FIELDS = `${BRAND_PAGE_BRAND_FIELDS} brand_slug disabled`;
/** Brand media fields grouping can write and Undo can put back. */
const MEDIA_FIELDS = ['logo', 'banner'] as const;
type MediaField = (typeof MEDIA_FIELDS)[number];

type GroupingRecord = BrandGrouping & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

export type BrandGroupingView = {
  _id: string;
  request_id: string;
  country: string;
  brand_id: string;
  brand_name: string;
  brand_created: boolean;
  links: Array<{ offer_id: string; before_brand_id: string | null }>;
  brand_before: BrandGroupingBrandSnapshot | null;
  brand_after: BrandGroupingBrandSnapshot;
  status: BrandGrouping['status'];
  applied_by: BrandGrouping['applied_by'];
  applied_at: string;
  undone_by: BrandGrouping['undone_by'];
  undone_at: string | null;
  undo_result: BrandGroupingUndoResult | null;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function idOf(value: { _id: unknown }): string {
  return String(value._id);
}

function oid(value: string): Types.ObjectId {
  return new Types.ObjectId(value);
}

/** A market the admin groups in: an ISO-2 code (Global is not a market). */
function marketOf(country: string): string {
  const iso = toIso2Server(country);
  if (!/^[A-Z]{2}$/.test(iso)) {
    throw new BadRequestException('Pick a country, e.g. TH.');
  }
  return iso;
}

function requestHash(dto: PreviewBrandGroupingDto, country: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        country,
        offer_ids: [...dto.offer_ids].map(String).sort(),
        brand_id: dto.brand_id ?? null,
        brand_name: text(dto.brand_name) || null,
        logo_offer_id: dto.logo_offer_id ?? null,
        cover_offer_id: dto.cover_offer_id ?? null,
      }),
    )
    .digest('hex');
}

function snapshotOf(brand: GroupingBrand): BrandGroupingBrandSnapshot {
  return {
    brand_name: text(brand.brand_name),
    brand_slug: text(brand.brand_slug),
    logo: brand.logo ?? null,
    logo_asset: brand.logo_asset ?? null,
    banner: brand.banner ?? null,
    banner_asset: brand.banner_asset ?? null,
  };
}

/** Media fields whose value differs between two snapshots. */
function changedMedia(
  before: BrandGroupingBrandSnapshot,
  after: BrandGroupingBrandSnapshot,
): MediaField[] {
  return MEDIA_FIELDS.filter((f) => (before[f] ?? null) !== (after[f] ?? null));
}

/** Sets each field to its snapshot value, or removes it when it had none. */
function restoreUpdate(
  snapshot: BrandGroupingBrandSnapshot,
  fields: readonly MediaField[],
): Record<string, Record<string, unknown>> {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, 1> = {};
  for (const field of fields) {
    const assetField = `${field}_asset` as const;
    if (snapshot[field]) $set[field] = snapshot[field];
    else $unset[field] = 1;
    if (snapshot[assetField]) $set[assetField] = snapshot[assetField];
    else $unset[assetField] = 1;
  }
  return mongoose.trusted({
    ...(Object.keys($set).length ? { $set } : {}),
    ...(Object.keys($unset).length ? { $unset } : {}),
  });
}

/** ", 2 moved from other brands" for the activity summary, or nothing. */
function movedSummary(moved: number): string {
  if (!moved) return '';
  return moved === 1
    ? ', 1 moved from another brand'
    : `, ${moved} moved from other brands`;
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Groups links (offers) into one Brand per market, with a preview of what
 * customers will see, an idempotent Apply and an Undo (#2875).
 *
 * Every write is conditional on the state the preview read (a link moves only
 * if it is still in the brand it was in), runs in one transaction once the
 * category-integrity switch is on, and before that puts back what it already
 * wrote if a later step fails. The grouping record (actor, time, before and
 * after) and the admin activity entry are written in the same unit.
 *
 * Grouping never uses brand routes: a route write flips `route_mode` and
 * rewrites offer countries, which customers feel.
 *
 * A chosen link that belongs to another brand moves (slice B). Only the
 * link's `brand_id` changes; the brand it leaves is never written or
 * deleted, so Undo restores it by moving the link back (and only checks it
 * was not deleted meanwhile). The admin must be allowed to change that brand
 * too.
 */
@Injectable()
export class BrandGroupingService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(BrandGrouping.name)
    private readonly groupingModel: Model<BrandGrouping>,
    @InjectModel(BrandRoute.name)
    private readonly routeModel: Model<BrandRoute>,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly mediaRegistry: PolicyMediaAssetRegistryService,
    private readonly activity: AdminActivityService,
  ) {}

  async preview(
    dto: PreviewBrandGroupingDto,
    access: AdminGeoAccess,
  ): Promise<BrandGroupingPreview> {
    return (await this.plan(dto, access)).preview;
  }

  async apply(
    dto: ApplyBrandGroupingDto,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<{
    grouping: BrandGroupingView;
    preview?: BrandGroupingPreview;
    replayed?: boolean;
  }> {
    const country = marketOf(dto.country);
    assertInScope([country], access.countrySet);
    const payloadHash = requestHash(dto, country);
    const prior = await this.findByRequest(dto.request_id);
    if (prior) return this.replay(prior, payloadHash);

    const { preview, offers, target } = await this.plan(dto, access);
    if (preview.blockers.length) {
      throw new ConflictException({
        message: preview.blockers.join(' '),
        blockers: preview.blockers,
      });
    }
    // A move changes another brand too, so it needs the preview that said
    // what that brand loses.
    if (preview.changes.moves.length && !dto.plan_hash) {
      throw new ConflictException(
        'Moving a link out of another brand needs the preview you approved. Preview again, then Apply.',
      );
    }
    // The admin approved one preview; if the data changed since, the result
    // (logo, main link, rate) could differ, so ask for a fresh preview.
    if (dto.plan_hash && dto.plan_hash !== preview.plan_hash) {
      throw new ConflictException(
        'Something changed since the preview. Preview again before applying.',
      );
    }

    const isNew = target.kind === 'new';
    const brandId = isNew ? new Types.ObjectId() : target.brand._id;
    const offerById = new Map(offers.map((o) => [idOf(o), o]));
    const links: BrandGroupingLink[] = preview.changes.link_offer_ids.map(
      (id) => ({
        offer_id: oid(id),
        before_brand_id: offerById.get(id)?.brand_id ?? null,
      }),
    );
    const movedFrom = links
      .filter((l) => l.before_brand_id)
      .map((l) => ({
        offer_id: String(l.offer_id),
        brand_id: String(l.before_brand_id),
      }));
    const media = preview.changes.brand_media;
    const brandBefore = isNew ? null : snapshotOf(target.brand);
    const brandAfter: BrandGroupingBrandSnapshot = {
      ...(brandBefore ?? {
        brand_name: preview.brand.name,
        brand_slug: preview.brand.slug,
      }),
      ...(media.logo
        ? {
            logo: media.logo.url,
            logo_asset: media.logo.asset ?? null,
          }
        : {}),
      ...(media.banner
        ? {
            banner: media.banner.url,
            banner_asset: media.banner.asset ?? null,
          }
        : {}),
    };
    const record: BrandGrouping = {
      request_id: dto.request_id,
      payload_hash: payloadHash,
      country,
      brand_id: brandId,
      brand_created: isNew,
      links,
      brand_before: brandBefore,
      brand_after: brandAfter,
      status: 'applied',
      applied_by: { id: actor.id, label: actor.label },
      applied_at: new Date(),
    };

    try {
      const saved = await this.inOneUnit(async (session, compensate) => {
        const options = session ? { session } : undefined;
        if (isNew) {
          await this.brandModel.create(
            [
              {
                _id: brandId,
                brand_name: preview.brand.name,
                brand_slug: preview.brand.slug,
                default_country: country,
                is_global: false,
                description: '',
                categories: [],
                ...(media.logo
                  ? { logo: media.logo.url, logo_asset: media.logo.asset }
                  : {}),
                ...(media.banner
                  ? {
                      banner: media.banner.url,
                      banner_asset: media.banner.asset,
                    }
                  : {}),
              },
            ],
            options,
          );
          compensate(
            () => this.brandModel.deleteOne({ _id: brandId }),
            `grouping's new brand ${String(brandId)}`,
          );
        } else {
          const fields = changedMedia(brandBefore!, brandAfter);
          if (fields.length) {
            const filter: Record<string, unknown> = { _id: brandId };
            const $set: Record<string, unknown> = {};
            for (const field of fields) {
              filter[field] = brandBefore![field] ?? null;
              $set[field] = brandAfter[field];
              $set[`${field}_asset`] = brandAfter[`${field}_asset`] ?? null;
            }
            const res = await this.brandModel.updateOne(
              filter,
              { $set },
              options,
            );
            if (res.matchedCount !== 1) {
              throw new ConflictException(
                `${preview.brand.name} was changed while you were grouping. Preview again.`,
              );
            }
            compensate(
              () =>
                this.brandModel.updateOne(
                  { _id: brandId },
                  restoreUpdate(brandBefore!, fields),
                ),
              `grouping's media of brand ${String(brandId)}`,
            );
          }
        }
        if (session) {
          for (const url of [media.logo?.url, media.banner?.url]) {
            if (url)
              await this.mediaRegistry.touchAttachInSession(url, session);
          }
        }

        for (const link of links) {
          const shown = preview.links.find(
            (l) => l.offer_id === String(link.offer_id),
          );
          const name = shown?.name ?? String(link.offer_id);
          if (link.before_brand_id) {
            // The preview blocked a link a brand route of its brand points
            // at; a route added since must block it too, or that brand would
            // route to another brand's link. Counted in the unit, right
            // before the move.
            const routed = await this.routeModel
              .countDocuments({
                brand_id: link.before_brand_id,
                integration_id: link.offer_id,
              })
              .session(session ?? null)
              .exec();
            if (routed > 0) {
              const from = shown?.move_from?.brand_name || 'its brand';
              throw new ConflictException(
                `${name} is now a brand route of ${from}. Preview again.`,
              );
            }
          }
          const res = await this.offerModel.updateOne(
            { _id: link.offer_id, brand_id: link.before_brand_id ?? null },
            { $set: { brand_id: brandId } },
            options,
          );
          if (res.matchedCount !== 1) {
            throw new ConflictException(
              `${name} changed while you were grouping. Preview again.`,
            );
          }
          compensate(
            () =>
              this.offerModel.updateOne(
                { _id: link.offer_id, brand_id: brandId },
                link.before_brand_id
                  ? { $set: { brand_id: link.before_brand_id } }
                  : { $unset: { brand_id: 1 } },
              ),
            `grouping of link ${String(link.offer_id)} into brand ${String(brandId)}`,
          );
        }

        // #5549: a moved link's Involve duplicate row (the same campaign)
        // must be in no brand or in this one, as the preview checked. The
        // write holds it in this unit, so a join or Attach of the campaign
        // racing this Apply conflicts and the campaign is never split.
        const moved = links.map(
          (link) =>
            offerById.get(String(link.offer_id)) ?? { _id: link.offer_id },
        );
        if (
          !(await holdInvolveDuplicates(
            this.offerModel,
            moved,
            brandId,
            session,
          ))
        ) {
          throw new ConflictException(
            'Another row of the same Involve campaign was put in another brand while you were grouping. Preview again.',
          );
        }

        if (!isNew) {
          // The brand must still exist, and not be deleted, once the links
          // point at it: an Undo may remove it, or a delete switch it off,
          // after the preview (#3112). A delete only switches a brand off,
          // so "still there" means not switched off. Writing the brand, not
          // just reading it, makes a racing delete conflict with this
          // transaction. Without transactions it runs after the link writes,
          // so a delete in between is still caught, and Undo looks again
          // after its delete for the other order.
          const res = await this.brandModel.updateOne(
            { _id: brandId, disabled: mongoose.trusted({ $ne: true }) },
            { $set: { updatedAt: new Date() } },
            options,
          );
          if (res.matchedCount !== 1) {
            throw new ConflictException(
              `${preview.brand.name} was deleted or switched off while you were grouping. Preview again.`,
            );
          }
        }

        const [created] = await this.groupingModel.create([record], options);
        compensate(
          () => this.groupingModel.deleteOne({ _id: created._id }),
          `grouping record ${String(created._id)}`,
        );
        const groupingId = String(created._id);
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'brand.grouping.applied',
            entity_type: 'brand',
            entity_id: String(brandId),
            summary: `Grouped ${links.length} links into ${preview.brand.name} (${country})${movedSummary(movedFrom.length)}`,
            metadata: {
              ...activityGeoMetadata([country], access),
              grouping_id: groupingId,
              country,
              offer_ids: links.map((l) => String(l.offer_id)),
              moved_from: movedFrom,
              brand_created: isNew,
              brand_before: brandBefore,
              brand_after: brandAfter,
            },
          },
          session,
        );
        return { ...record, _id: created._id } as GroupingRecord;
      });
      return { grouping: this.view(saved), preview };
    } catch (error) {
      // Two Applies with one request id at once (a double-submit or a retry):
      // whichever way the loser failed, return the winner's result.
      const winner = await this.findByRequest(dto.request_id);
      if (winner) return this.replay(winner, payloadHash);
      if (isDuplicateKey(error)) {
        // Otherwise another admin created a brand with this name meanwhile.
        throw new ConflictException(
          `A brand called "${preview.brand.name}" was just created. Preview again.`,
        );
      }
      throw error;
    }
  }

  async undo(
    id: string,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<{ grouping: BrandGroupingView }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid grouping id.');
    }
    const grouping = (await this.groupingModel
      .findById(oid(id))
      .lean()) as GroupingRecord | null;
    if (!grouping) throw new NotFoundException('Grouping not found.');
    assertInScope([grouping.country], access.countrySet);
    if (grouping.status === 'undone') return { grouping: this.view(grouping) };
    if (!isHqCountrySet(access.countrySet)) {
      // Undo may put back an existing brand's logo and cover, so the admin
      // must be allowed to change that brand, as Apply required.
      if (!grouping.brand_created) {
        const brand = (await this.brandModel
          .findById(grouping.brand_id, BRAND_FIELDS)
          .lean()) as unknown as GroupingBrand | null;
        if (brand) {
          const members = (await this.offerModel
            .find({ brand_id: brand._id }, 'countries countries_iso')
            .lean()) as unknown as GroupingOffer[];
          assertBrandMutable({
            isGlobal: brand.is_global,
            defaultCountry: brand.default_country,
            variantTokens: members.flatMap((m) => tokensFromOffer(m)),
            access,
          });
        }
      }
      const offers = (await this.offerModel
        .find(
          {
            _id: mongoose.trusted({
              $in: grouping.links.map((l) => l.offer_id),
            }),
          },
          'countries countries_iso',
        )
        .lean()) as unknown as GroupingOffer[];
      for (const offer of offers) {
        assertOfferWritable(tokensFromOffer(offer), access);
      }
      // Undo moves links back into the brands they came from, so the admin
      // must be allowed to change those brands, as Apply required. Those
      // links count as the brand's again, as they did when Apply checked: a
      // brand whose only link in the admin's country was moved out stays
      // theirs to put back.
      const offerById = new Map(offers.map((o) => [idOf(o), o]));
      const returning = new Map<string, GroupingOffer[]>();
      for (const link of grouping.links) {
        if (!link.before_brand_id) continue;
        const offer = offerById.get(String(link.offer_id));
        if (!offer) continue;
        const key = String(link.before_brand_id);
        returning.set(key, [...(returning.get(key) ?? []), offer]);
      }
      for (const [sourceId, back] of returning) {
        const source = (await this.brandModel
          .findById(oid(sourceId), BRAND_FIELDS)
          .lean()) as unknown as GroupingBrand | null;
        if (!source) continue;
        const members = (await this.offerModel
          .find({ brand_id: source._id }, 'countries countries_iso')
          .lean()) as unknown as GroupingOffer[];
        assertBrandMutable({
          isGlobal: source.is_global,
          defaultCountry: source.default_country,
          variantTokens: [...members, ...back].flatMap((m) =>
            tokensFromOffer(m),
          ),
          access,
        });
      }
    }

    const brandId = grouping.brand_id;
    try {
      const updated = await this.inOneUnit(async (session, compensate) => {
        const options = session ? { session } : undefined;
        const reverted: string[] = [];
        // Every link not put back; `sourceDeleted` are the ones among them
        // that stayed because the brand they came from was deleted.
        const skipped: string[] = [];
        const sourceDeleted: string[] = [];
        const notes: string[] = [];
        for (const link of grouping.links) {
          const res = await this.offerModel.updateOne(
            { _id: link.offer_id, brand_id: brandId },
            link.before_brand_id
              ? { $set: { brand_id: link.before_brand_id } }
              : { $unset: { brand_id: 1 } },
            options,
          );
          if (res.matchedCount === 1 && link.before_brand_id) {
            // A moved link goes back only into a brand that is still there:
            // an emptied brand may have been deleted since, which switches
            // it off (customers no longer see its links) or removes it.
            // Writing it makes a racing delete conflict, as in Apply; without
            // transactions it runs after the link write for the same reason.
            const back = await this.brandModel.updateOne(
              {
                _id: link.before_brand_id,
                disabled: mongoose.trusted({ $ne: true }),
              },
              { $set: { updatedAt: new Date() } },
              options,
            );
            if (back.matchedCount !== 1) {
              await this.offerModel.updateOne(
                { _id: link.offer_id, brand_id: link.before_brand_id },
                { $set: { brand_id: brandId } },
                options,
              );
              skipped.push(String(link.offer_id));
              sourceDeleted.push(String(link.offer_id));
              continue;
            }
          }
          if (res.matchedCount === 1) {
            reverted.push(String(link.offer_id));
            compensate(
              () =>
                this.offerModel.updateOne(
                  {
                    _id: link.offer_id,
                    brand_id: link.before_brand_id ?? null,
                  },
                  { $set: { brand_id: brandId } },
                ),
              `undo of grouping ${String(grouping._id)}, link ${String(link.offer_id)}`,
            );
          } else {
            skipped.push(String(link.offer_id));
          }
        }
        // #5549 review: a link going back into the brand it came from must
        // not split its Involve campaign: the campaign's other row must be
        // in no brand or in that brand, as Apply and Attach require. The
        // write holds it in this unit (a racing write conflicts; without a
        // transaction it is checked after the links moved). Refused, not
        // skipped: a partial Undo would leave this grouping's links in two
        // places, and the admin can move the other row first, then Undo.
        const goingBack = new Map<string, Types.ObjectId[]>();
        for (const link of grouping.links) {
          if (!link.before_brand_id) continue;
          if (!reverted.includes(String(link.offer_id))) continue;
          const key = String(link.before_brand_id);
          goingBack.set(key, [...(goingBack.get(key) ?? []), link.offer_id]);
        }
        if (goingBack.size > 0) {
          const rows = (await this.offerModel
            .find(
              {
                _id: mongoose.trusted({ $in: [...goingBack.values()].flat() }),
              },
              'source offer_id',
            )
            .session(session ?? null)
            .lean()) as unknown as InvolveRow[];
          for (const [into, ids] of goingBack) {
            const going = rows.filter((row) =>
              ids.some((id) => String(id) === String(row._id)),
            );
            if (
              !(await holdInvolveDuplicates(
                this.offerModel,
                going,
                oid(into),
                session,
              ))
            ) {
              // Ids only. Moving the other row alone into the old brand is
              // itself refused (it would split the campaign the other way),
              // so the words give the two ways that work.
              const held = await duplicateHeldElsewhere(
                this.offerModel,
                going,
                oid(into),
                session,
              );
              const link = held?.row ?? 'a link';
              const other = held
                ? `link ${held.duplicate} of the same Involve campaign is in brand ${held.brand}`
                : 'another link of the same Involve campaign is in another brand';
              throw new ConflictException({
                code: GROUPING_UNDO_SPLITS_CAMPAIGN,
                message:
                  `Undoing this grouping would put ${held ? `link ${link}` : link} back into brand ${into}, while ${other}. ` +
                  `Undo the later grouping that moved that link, or group both links into brand ${into} together.`,
              });
            }
          }
        }

        const sourceGone = sourceDeleted.length;
        if (sourceGone) {
          const into = text(grouping.brand_after.brand_name) || 'the brand';
          notes.push(
            sourceGone === 1
              ? `1 link stayed in ${into} because the brand it came from was deleted.`
              : `${sourceGone} links stayed in ${into} because the brands they came from were deleted.`,
          );
        }

        let brandRemoved = false;
        let mediaRestored = false;
        if (grouping.brand_created) {
          const remaining = await this.offerModel
            .countDocuments({ brand_id: brandId })
            .session(session ?? null)
            .exec();
          const routes = await this.routeModel
            .countDocuments({ brand_id: brandId })
            .session(session ?? null)
            .exec();
          // A later grouping that moved links out of this brand puts them
          // back here on its own Undo; removing the brand would leave them
          // where they are instead.
          const movedOut = await this.groupingModel
            .countDocuments({
              status: 'applied',
              'links.before_brand_id': brandId,
            })
            .session(session ?? null)
            .exec();
          // Links that stayed because their old brand was deleted were in
          // the grouping, not added after it.
          const added = Math.max(0, remaining - sourceGone);
          if (added > 0) {
            notes.push(
              `The brand still has ${added} link${added === 1 ? '' : 's'} added after grouping, so it was kept.`,
            );
          } else if (remaining > 0) {
            notes.push(
              sourceGone === 1
                ? 'The brand was kept for the link that stayed.'
                : 'The brand was kept for the links that stayed.',
            );
          } else if (routes > 0) {
            notes.push('The brand has routes now, so it was kept.');
          } else if (movedOut > 0) {
            notes.push(
              'Another grouping moved links out of this brand, so it was kept. Undoing that grouping puts them back here.',
            );
          } else {
            const brand = await this.brandModel
              .findById(brandId)
              .session(session ?? null)
              .lean();
            if (brand) {
              await this.brandModel.deleteOne({ _id: brandId }, options);
              // Without transactions an Apply can add a link between the
              // count and the delete; look again and put the brand back
              // exactly as it was, so no link points at a removed brand.
              const joined = await this.offerModel
                .countDocuments({ brand_id: brandId })
                .session(session ?? null)
                .exec();
              if (joined > 0) {
                await this.brandModel.collection.insertOne(
                  brand as unknown as Record<string, unknown>,
                  options,
                );
                notes.push(
                  'A link was added to the brand while it was being undone, so the brand was kept.',
                );
              } else {
                brandRemoved = true;
                compensate(
                  () =>
                    this.brandModel.collection.insertOne(
                      brand as unknown as Record<string, unknown>,
                    ),
                  `undo of grouping ${String(grouping._id)}, brand ${String(brandId)}`,
                );
              }
            }
          }
        } else if (grouping.brand_before) {
          const fields = changedMedia(
            grouping.brand_before,
            grouping.brand_after,
          );
          if (fields.length) {
            const filter: Record<string, unknown> = { _id: brandId };
            for (const field of fields) {
              filter[field] = grouping.brand_after[field] ?? null;
            }
            const res = await this.brandModel.updateOne(
              filter,
              restoreUpdate(grouping.brand_before, fields),
              options,
            );
            if (res.matchedCount === 1) {
              mediaRestored = true;
              compensate(
                () =>
                  this.brandModel.updateOne(
                    { _id: brandId },
                    restoreUpdate(grouping.brand_after, fields),
                  ),
                `undo of grouping ${String(grouping._id)}, media of brand ${String(brandId)}`,
              );
            } else {
              notes.push(
                'The brand logo or cover was changed after grouping, so it was left as it is.',
              );
            }
          }
        }

        const undoResult: BrandGroupingUndoResult = {
          reverted,
          skipped,
          source_deleted: sourceDeleted,
          brand_removed: brandRemoved,
          media_restored: mediaRestored,
          notes,
        };
        const done = (await this.groupingModel
          .findOneAndUpdate(
            { _id: grouping._id, status: 'applied' },
            {
              $set: {
                status: 'undone',
                undone_by: { id: actor.id, label: actor.label },
                undone_at: new Date(),
                undo_result: undoResult,
              },
            },
            { ...options, returnDocument: 'after' },
          )
          .lean()) as GroupingRecord | null;
        if (!done) {
          throw new ConflictException('This grouping was already undone.');
        }
        compensate(
          () =>
            this.groupingModel.updateOne(
              { _id: grouping._id },
              {
                $set: { status: 'applied' },
                $unset: { undone_by: 1, undone_at: 1, undo_result: 1 },
              },
            ),
          `undo of grouping ${String(grouping._id)}, its record`,
        );
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'brand.grouping.undone',
            entity_type: 'brand',
            entity_id: String(brandId),
            summary: `Undid grouping of ${reverted.length} links into ${text(grouping.brand_after.brand_name)} (${grouping.country})`,
            metadata: {
              ...activityGeoMetadata([grouping.country], access),
              grouping_id: String(grouping._id),
              country: grouping.country,
              reverted,
              skipped,
              source_deleted: sourceDeleted,
              brand_removed: brandRemoved,
              media_restored: mediaRestored,
              // The undo turns the grouped state back into the earlier one.
              brand_before: grouping.brand_after,
              brand_after: brandRemoved ? null : grouping.brand_before,
            },
          },
          session,
        );
        return done;
      });
      return { grouping: this.view(updated) };
    } catch (error) {
      // A second Undo racing this one: return the finished record instead.
      if (error instanceof ConflictException) {
        const now = (await this.groupingModel
          .findById(grouping._id)
          .lean()) as GroupingRecord | null;
        if (now?.status === 'undone') return { grouping: this.view(now) };
      }
      throw error;
    }
  }

  async list(
    query: ListBrandGroupingsQueryDto,
    access: AdminGeoAccess,
  ): Promise<{ data: BrandGroupingView[] }> {
    const filter: Record<string, unknown> = {};
    if (query.country) {
      const country = marketOf(query.country);
      assertInScope([country], access.countrySet);
      filter.country = country;
    } else if (!isHqCountrySet(access.countrySet)) {
      filter.country = mongoose.trusted({ $in: [...access.countrySet] });
    }
    const rows = (await this.groupingModel
      .find(filter)
      .sort({ applied_at: -1 })
      .limit(query.limit ?? 20)
      .lean()) as GroupingRecord[];
    return { data: rows.map((row) => this.view(row)) };
  }

  /** Reads everything the planner needs, checking the admin's markets. */
  private async plan(dto: PreviewBrandGroupingDto, access: AdminGeoAccess) {
    const country = marketOf(dto.country);
    assertInScope([country], access.countrySet);
    const brandName = text(dto.brand_name);
    if (Boolean(dto.brand_id) === Boolean(brandName)) {
      throw new BadRequestException(
        'Choose an existing brand or give a new brand name (one of the two).',
      );
    }
    const ids = [...new Set(dto.offer_ids.map(String))];
    for (const id of [dto.brand_id, ...ids]) {
      if (id && !Types.ObjectId.isValid(id)) {
        throw new BadRequestException(`Invalid id: ${id}`);
      }
    }

    const found = (await this.offerModel
      .find({ _id: mongoose.trusted({ $in: ids.map(oid) }) }, OFFER_FIELDS)
      .lean()) as unknown as GroupingOffer[];
    const byId = new Map(found.map((o) => [idOf(o), o]));
    const offers = ids
      .map((id) => byId.get(id))
      .filter((o): o is GroupingOffer => Boolean(o));
    const missingIds = ids.filter((id) => !byId.has(id));
    for (const offer of offers) {
      assertOfferWritable(tokensFromOffer(offer), access);
    }

    let target: GroupingTarget;
    if (dto.brand_id) {
      const brand = (await this.brandModel
        .findById(oid(dto.brand_id), BRAND_FIELDS)
        .lean()) as unknown as GroupingBrand | null;
      if (!brand) throw new NotFoundException('Brand not found.');
      const members = (await this.offerModel
        .find({ brand_id: brand._id }, OFFER_FIELDS)
        .lean()) as unknown as GroupingOffer[];
      assertBrandMutable({
        isGlobal: brand.is_global,
        defaultCountry: brand.default_country,
        variantTokens: members.flatMap((m) => tokensFromOffer(m)),
        access,
      });
      target = { kind: 'existing', brand, members };
    } else {
      const slug = slugifyBrandName(brandName);
      const taken = slug
        ? ((await this.brandModel
            .findOne({ brand_slug: slug }, '_id brand_name')
            .lean()) as { _id: unknown; brand_name?: string } | null)
        : null;
      target = {
        kind: 'new',
        name: brandName,
        slug,
        slugTakenBy: taken
          ? { _id: idOf(taken), name: text(taken.brand_name) || slug }
          : null,
      };
    }

    const targetId = target.kind === 'existing' ? idOf(target.brand) : null;
    const otherIds = [
      ...new Set(
        offers
          .map((o) => (o.brand_id ? String(o.brand_id) : null))
          .filter((id): id is string => Boolean(id) && id !== targetId),
      ),
    ];
    // Links in another brand move out of it: read that brand, its links and
    // its routes, so the preview can say what it loses (slice B).
    const others = otherIds.length
      ? ((await this.brandModel
          .find(
            { _id: mongoose.trusted({ $in: otherIds.map(oid) }) },
            BRAND_FIELDS,
          )
          .lean()) as unknown as GroupingBrand[])
      : [];
    const currentMembers = new Map<string, GroupingOffer[]>();
    const routedLinkIds = new Set<string>();
    if (otherIds.length) {
      const members = (await this.offerModel
        .find(
          { brand_id: mongoose.trusted({ $in: otherIds.map(oid) }) },
          OFFER_FIELDS,
        )
        .lean()) as unknown as GroupingOffer[];
      for (const member of members) {
        const key = String(member.brand_id);
        currentMembers.set(key, [...(currentMembers.get(key) ?? []), member]);
      }
      for (const brand of others) {
        assertBrandMutable({
          isGlobal: brand.is_global,
          defaultCountry: brand.default_country,
          variantTokens: (currentMembers.get(idOf(brand)) ?? []).flatMap((m) =>
            tokensFromOffer(m),
          ),
          access,
        });
      }
      const moving = offers.filter(
        (o) => o.brand_id && otherIds.includes(String(o.brand_id)),
      );
      const routes = (await this.routeModel
        .find(
          {
            brand_id: mongoose.trusted({ $in: otherIds.map(oid) }),
            integration_id: mongoose.trusted({ $in: moving.map((o) => o._id) }),
          },
          'brand_id integration_id',
        )
        .lean()) as unknown as Array<{
        brand_id: unknown;
        integration_id: unknown;
      }>;
      for (const route of routes) {
        const offer = moving.find(
          (o) => idOf(o) === String(route.integration_id),
        );
        if (offer && String(offer.brand_id) === String(route.brand_id)) {
          routedLinkIds.add(idOf(offer));
        }
      }
    }

    // #5549: a link whose Involve duplicate row is in another brand.
    const splitLinkIds = await rowsSplitFromDuplicate(
      this.offerModel,
      offers,
      targetId,
    );

    const preview = planBrandGrouping({
      country,
      offers,
      missingIds,
      target,
      currentBrands: new Map(others.map((b) => [idOf(b), b])),
      currentMembers,
      routedLinkIds,
      splitLinkIds,
      logoOfferId: dto.logo_offer_id,
      coverOfferId: dto.cover_offer_id,
    });
    return { preview, offers, target, country };
  }

  /** The unit grouping and the brand join share (`brand-grouping.unit.ts`). */
  private inOneUnit<T>(
    work: (
      session: ClientSession | undefined,
      compensate: Compensate,
    ) => Promise<T>,
  ): Promise<T> {
    return runInOneUnit(this.categoryIntegrity, work);
  }

  private async findByRequest(
    requestId: string,
  ): Promise<GroupingRecord | null> {
    return (await this.groupingModel
      .findOne({ request_id: requestId })
      .lean()) as GroupingRecord | null;
  }

  private replay(prior: GroupingRecord, payloadHash: string) {
    if (prior.payload_hash !== payloadHash) {
      throw new ConflictException(
        'This request id was already used for a different grouping.',
      );
    }
    return { grouping: this.view(prior), replayed: true };
  }

  private view(row: GroupingRecord): BrandGroupingView {
    return {
      _id: String(row._id),
      request_id: row.request_id,
      country: row.country,
      brand_id: String(row.brand_id),
      brand_name: text(row.brand_after?.brand_name),
      brand_created: row.brand_created,
      links: (row.links ?? []).map((l) => ({
        offer_id: String(l.offer_id),
        before_brand_id: l.before_brand_id ? String(l.before_brand_id) : null,
      })),
      brand_before: row.brand_before ?? null,
      brand_after: row.brand_after,
      status: row.status,
      applied_by: row.applied_by,
      applied_at: new Date(row.applied_at).toISOString(),
      undone_by: row.undone_by ?? null,
      undone_at: row.undone_at ? new Date(row.undone_at).toISOString() : null,
      undo_result: row.undo_result ?? null,
    };
  }
}
