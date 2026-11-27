import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types, type ClientSession } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { toIso2Server } from 'src/utils/country';

import type { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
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
  BrandGroupingPort,
  type GroupingLinkRow,
  type GroupingRow,
  type GroupingScope,
  type InvolveOfferRow,
  type MediaField,
  type NewGrouping,
} from './brand-grouping.port';
import type {
  BrandGrouping,
  BrandGroupingBrandSnapshot,
  BrandGroupingUndoResult,
} from './brand-grouping.schema';
import { runInOneUnitWithTx, type Compensate } from './brand-grouping.unit';

/**
 * #5549 review: an Undo refused because it would split an Involve campaign
 * across two brands. Allowlisted in `FEATURE_ERROR_CODES`.
 */
const GROUPING_UNDO_SPLITS_CAMPAIGN = 'GROUPING_UNDO_SPLITS_CAMPAIGN';

/** Brand media fields grouping can write and Undo can put back. */
const MEDIA_FIELDS: readonly MediaField[] = ['logo', 'banner'];

/** A grouping record as the port answers it (its ids as text). */
type GroupingRecord = GroupingRow;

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

/** What the Involve duplicate checks read of an offer: its id, source and campaign id. */
function involveRow(row: {
  _id: unknown;
  source?: unknown;
  offer_id?: unknown;
}): InvolveOfferRow {
  return { _id: String(row._id), source: row.source, offer_id: row.offer_id };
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

/** ", 2 moved from other brands" for the activity summary, or nothing. */
function movedSummary(moved: number): string {
  if (!moved) return '';
  return moved === 1
    ? ', 1 moved from another brand'
    : `, ${moved} moved from other brands`;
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
 *
 * Every read and write of offers, brands, brand routes and grouping records
 * goes through `BrandGroupingPort` (#6402 Part 37); ids cross it as text.
 */
@Injectable()
export class BrandGroupingService {
  constructor(
    private readonly port: BrandGroupingPort,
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
    const brandId = isNew ? this.port.newBrandId() : idOf(target.brand);
    const offerById = new Map(offers.map((o) => [idOf(o), o]));
    const links: GroupingLinkRow[] = preview.changes.link_offer_ids.map(
      (id) => {
        const before = offerById.get(id)?.brand_id;
        return {
          offer_id: id,
          before_brand_id: before ? String(before) : null,
        };
      },
    );
    const movedFrom = links
      .filter((l) => l.before_brand_id)
      .map((l) => ({
        offer_id: l.offer_id,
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
    const record: NewGrouping = {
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
      const saved = await this.inOneUnit(async (tx, compensate) => {
        const session = this.sessionOf(tx);
        if (isNew) {
          await this.port.createBrand(
            {
              _id: brandId,
              brand_name: preview.brand.name,
              brand_slug: preview.brand.slug,
              default_country: country,
              ...(media.logo ? { logo: media.logo } : {}),
              ...(media.banner ? { banner: media.banner } : {}),
            },
            tx,
          );
          compensate(
            () => this.port.discardBrand(brandId),
            `grouping's new brand ${brandId}`,
          );
        } else {
          const fields = changedMedia(brandBefore!, brandAfter);
          if (fields.length) {
            const written = await this.port.setBrandMedia(
              brandId,
              fields,
              brandBefore!,
              brandAfter,
              tx,
            );
            if (!written) {
              throw new ConflictException(
                `${preview.brand.name} was changed while you were grouping. Preview again.`,
              );
            }
            compensate(
              () => this.port.putBrandMediaBack(brandId, fields, brandBefore!),
              `grouping's media of brand ${brandId}`,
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
          const shown = preview.links.find((l) => l.offer_id === link.offer_id);
          const name = shown?.name ?? link.offer_id;
          if (link.before_brand_id) {
            // The preview blocked a link a brand route of its brand points
            // at; a route added since must block it too, or that brand would
            // route to another brand's link. Counted in the unit, right
            // before the move.
            const routed = await this.port.countRoutesToLink(
              link.before_brand_id,
              link.offer_id,
              tx,
            );
            if (routed > 0) {
              const from = shown?.move_from?.brand_name || 'its brand';
              throw new ConflictException(
                `${name} is now a brand route of ${from}. Preview again.`,
              );
            }
          }
          const moved = await this.port.moveLink(
            link.offer_id,
            link.before_brand_id,
            brandId,
            tx,
          );
          if (!moved) {
            throw new ConflictException(
              `${name} changed while you were grouping. Preview again.`,
            );
          }
          compensate(
            () =>
              this.port.putLinkBack(
                link.offer_id,
                brandId,
                link.before_brand_id,
              ),
            `grouping of link ${link.offer_id} into brand ${brandId}`,
          );
        }

        // #5549: a moved link's Involve duplicate row (the same campaign)
        // must be in no brand or in this one, as the preview checked. The
        // write holds it in this unit, so a join or Attach of the campaign
        // racing this Apply conflicts and the campaign is never split.
        const movedRows = links.map((link) =>
          involveRow(offerById.get(link.offer_id) ?? { _id: link.offer_id }),
        );
        if (!(await this.port.holdDuplicates(movedRows, brandId, tx))) {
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
          const live = await this.port.touchLiveBrand(brandId, tx);
          if (!live) {
            throw new ConflictException(
              `${preview.brand.name} was deleted or switched off while you were grouping. Preview again.`,
            );
          }
        }

        const groupingId = await this.port.createGrouping(record, tx);
        compensate(
          () => this.port.discardGrouping(groupingId),
          `grouping record ${groupingId}`,
        );
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'brand.grouping.applied',
            entity_type: 'brand',
            entity_id: brandId,
            summary: `Grouped ${links.length} links into ${preview.brand.name} (${country})${movedSummary(movedFrom.length)}`,
            metadata: {
              ...activityGeoMetadata([country], access),
              grouping_id: groupingId,
              country,
              offer_ids: links.map((l) => l.offer_id),
              moved_from: movedFrom,
              brand_created: isNew,
              brand_before: brandBefore,
              brand_after: brandAfter,
            },
          },
          session,
        );
        return { ...record, _id: groupingId } as GroupingRecord;
      });
      return { grouping: this.view(saved), preview };
    } catch (error) {
      // Two Applies with one request id at once (a double-submit or a retry):
      // whichever way the loser failed, return the winner's result.
      const winner = await this.findByRequest(dto.request_id);
      if (winner) return this.replay(winner, payloadHash);
      if (error instanceof DuplicateKeyError) {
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
    const grouping = await this.port.findGrouping(id);
    if (!grouping) throw new NotFoundException('Grouping not found.');
    assertInScope([grouping.country], access.countrySet);
    if (grouping.status === 'undone') return { grouping: this.view(grouping) };
    if (!isHqCountrySet(access.countrySet)) {
      // Undo may put back an existing brand's logo and cover, so the admin
      // must be allowed to change that brand, as Apply required.
      if (!grouping.brand_created) {
        const brand = (await this.port.brandById(
          grouping.brand_id,
        )) as unknown as GroupingBrand | null;
        if (brand) {
          const members = (await this.port.offersOfBrand(
            idOf(brand),
            'markets',
          )) as unknown as GroupingOffer[];
          assertBrandMutable({
            isGlobal: brand.is_global,
            defaultCountry: brand.default_country,
            variantTokens: members.flatMap((m) => tokensFromOffer(m)),
            access,
          });
        }
      }
      const offers = (await this.port.offersByIds(
        grouping.links.map((l) => l.offer_id),
        'markets',
      )) as unknown as GroupingOffer[];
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
        const offer = offerById.get(link.offer_id);
        if (!offer) continue;
        const key = link.before_brand_id;
        returning.set(key, [...(returning.get(key) ?? []), offer]);
      }
      for (const [sourceId, back] of returning) {
        const source = (await this.port.brandById(
          sourceId,
        )) as unknown as GroupingBrand | null;
        if (!source) continue;
        const members = (await this.port.offersOfBrand(
          idOf(source),
          'markets',
        )) as unknown as GroupingOffer[];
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
      const updated = await this.inOneUnit(async (tx, compensate) => {
        const session = this.sessionOf(tx);
        const reverted: string[] = [];
        // Every link not put back; `sourceDeleted` are the ones among them
        // that stayed because the brand they came from was deleted.
        const skipped: string[] = [];
        const sourceDeleted: string[] = [];
        const notes: string[] = [];
        for (const link of grouping.links) {
          const matched = await this.port.revertLink(
            link.offer_id,
            brandId,
            link.before_brand_id,
            tx,
          );
          if (matched && link.before_brand_id) {
            // A moved link goes back only into a brand that is still there:
            // an emptied brand may have been deleted since, which switches
            // it off (customers no longer see its links) or removes it.
            // Writing it makes a racing delete conflict, as in Apply; without
            // transactions it runs after the link write for the same reason.
            const back = await this.port.touchLiveBrand(
              link.before_brand_id,
              tx,
            );
            if (!back) {
              await this.port.moveLink(
                link.offer_id,
                link.before_brand_id,
                brandId,
                tx,
              );
              skipped.push(link.offer_id);
              sourceDeleted.push(link.offer_id);
              continue;
            }
          }
          if (matched) {
            reverted.push(link.offer_id);
            compensate(
              () =>
                this.port.regroupLink(
                  link.offer_id,
                  link.before_brand_id,
                  brandId,
                ),
              `undo of grouping ${grouping._id}, link ${link.offer_id}`,
            );
          } else {
            skipped.push(link.offer_id);
          }
        }
        // #5549 review: a link going back into the brand it came from must
        // not split its Involve campaign: the campaign's other row must be
        // in no brand or in that brand, as Apply and Attach require. The
        // write holds it in this unit (a racing write conflicts; without a
        // transaction it is checked after the links moved). Refused, not
        // skipped: a partial Undo would leave this grouping's links in two
        // places, and the admin can move the other row first, then Undo.
        const goingBack = new Map<string, string[]>();
        for (const link of grouping.links) {
          if (!link.before_brand_id) continue;
          if (!reverted.includes(link.offer_id)) continue;
          const key = link.before_brand_id;
          goingBack.set(key, [...(goingBack.get(key) ?? []), link.offer_id]);
        }
        if (goingBack.size > 0) {
          const rows = await this.port.involveFieldsOf(
            [...goingBack.values()].flat(),
            tx,
          );
          for (const [into, ids] of goingBack) {
            const going = rows.filter((row) =>
              ids.some((offerId) => offerId === String(row._id)),
            );
            if (!(await this.port.holdDuplicates(going, into, tx))) {
              // Ids only. Moving the other row alone into the old brand is
              // itself refused (it would split the campaign the other way),
              // so the words give the two ways that work.
              const held = await this.port.duplicateHeldElsewhere(
                going,
                into,
                tx,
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
          const remaining = await this.port.countLinks(brandId, tx);
          const routes = await this.port.countRoutes(brandId, tx);
          // A later grouping that moved links out of this brand puts them
          // back here on its own Undo; removing the brand would leave them
          // where they are instead.
          const movedOut = await this.port.countGroupingsMovingOut(brandId, tx);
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
            const brand = await this.port.copyBrand(brandId, tx);
            if (brand) {
              await this.port.deleteBrand(brandId, tx);
              // Without transactions an Apply can add a link between the
              // count and the delete; look again and put the brand back
              // exactly as it was, so no link points at a removed brand.
              const joined = await this.port.countLinks(brandId, tx);
              if (joined > 0) {
                await this.port.reinsertBrand(brand, tx);
                notes.push(
                  'A link was added to the brand while it was being undone, so the brand was kept.',
                );
              } else {
                brandRemoved = true;
                compensate(
                  () => this.port.putBrandBack(brand),
                  `undo of grouping ${grouping._id}, brand ${brandId}`,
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
            const restored = await this.port.restoreBrandMedia(
              brandId,
              fields,
              grouping.brand_after,
              grouping.brand_before,
              tx,
            );
            if (restored) {
              mediaRestored = true;
              compensate(
                () =>
                  this.port.putBrandMediaBack(
                    brandId,
                    fields,
                    grouping.brand_after,
                  ),
                `undo of grouping ${grouping._id}, media of brand ${brandId}`,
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
        const done = await this.port.markUndone(
          grouping._id,
          { id: actor.id, label: actor.label },
          new Date(),
          undoResult,
          tx,
        );
        if (!done) {
          throw new ConflictException('This grouping was already undone.');
        }
        compensate(
          () => this.port.reopenGrouping(grouping._id),
          `undo of grouping ${grouping._id}, its record`,
        );
        await this.activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'brand.grouping.undone',
            entity_type: 'brand',
            entity_id: brandId,
            summary: `Undid grouping of ${reverted.length} links into ${text(grouping.brand_after.brand_name)} (${grouping.country})`,
            metadata: {
              ...activityGeoMetadata([grouping.country], access),
              grouping_id: grouping._id,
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
        const now = await this.port.findGrouping(grouping._id);
        if (now?.status === 'undone') return { grouping: this.view(now) };
      }
      throw error;
    }
  }

  async list(
    query: ListBrandGroupingsQueryDto,
    access: AdminGeoAccess,
  ): Promise<{ data: BrandGroupingView[] }> {
    let scope: GroupingScope = { by: 'every-market' };
    if (query.country) {
      const country = marketOf(query.country);
      assertInScope([country], access.countrySet);
      scope = { by: 'market', market: country };
    } else if (!isHqCountrySet(access.countrySet)) {
      scope = { by: 'markets', markets: [...access.countrySet] };
    }
    const rows = await this.port.listGroupings(scope, query.limit ?? 20);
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

    const found = (await this.port.offersByIds(
      ids,
      'planner',
    )) as unknown as GroupingOffer[];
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
      const brand = (await this.port.brandById(
        dto.brand_id,
      )) as unknown as GroupingBrand | null;
      if (!brand) throw new NotFoundException('Brand not found.');
      const members = (await this.port.offersOfBrand(
        idOf(brand),
        'planner',
      )) as unknown as GroupingOffer[];
      assertBrandMutable({
        isGlobal: brand.is_global,
        defaultCountry: brand.default_country,
        variantTokens: members.flatMap((m) => tokensFromOffer(m)),
        access,
      });
      target = { kind: 'existing', brand, members };
    } else {
      const slug = slugifyBrandName(brandName);
      const taken = slug ? await this.port.brandBySlug(slug) : null;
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
      ? ((await this.port.brandsByIds(otherIds)) as unknown as GroupingBrand[])
      : [];
    const currentMembers = new Map<string, GroupingOffer[]>();
    const routedLinkIds = new Set<string>();
    if (otherIds.length) {
      const members = (await this.port.offersOfBrands(
        otherIds,
      )) as unknown as GroupingOffer[];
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
      const routes = await this.port.routesBetween(
        otherIds,
        moving.map((o) => idOf(o)),
      );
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
    const splitLinkIds = await this.port.offersSplitFromDuplicate(
      offers.map(involveRow),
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
    work: (tx: TransactionToken | null, compensate: Compensate) => Promise<T>,
  ): Promise<T> {
    return runInOneUnitWithTx(this.categoryIntegrity, work);
  }

  /**
   * The MongoDB session of the unit's transaction (undefined without one), for
   * the two callers that still take a session: the admin activity row
   * (`AdminActivityService.appendRequired`) and the media registry's touch
   * (`touchAttachInSession`). Every other write goes through the port with the
   * token. This is the one reference to `mongoSessionOf` in this file, so it is
   * the one named exception the model-injection lint will need when the folder
   * is listed (#6402 Part 39; the admin activity module moves in Part 3).
   */
  private sessionOf(tx: TransactionToken | null): ClientSession | undefined {
    return tx ? mongoSessionOf(tx) : undefined;
  }

  private async findByRequest(
    requestId: string,
  ): Promise<GroupingRecord | null> {
    return this.port.findGroupingByRequest(requestId);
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
