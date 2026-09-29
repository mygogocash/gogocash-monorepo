import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CountriesService } from 'src/countries/countries.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { StoredMediaService } from 'src/media/stored-media.service';
import {
  DEFAULT_BANNER_LINK_KIND,
  isBannerAppDestination,
} from 'src/offer/banner-destination.contract';
import {
  ALL_BRAND_BANNER_MODEL,
  Banner,
} from 'src/offer/schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';
import { requireSpecificPageBannerTarget } from 'src/offer/specific-page-banner.contract';
import {
  parsePublicCountryQuery,
  requireAdminCmsMarket,
} from 'src/utils/strict-cms-market';
import {
  UpdateBannerHomeDto,
  UpdateSpecificPageBannerDto,
} from './dto/update-admin.dto';
import {
  HQ_ACCESS,
  assertCanMutateGlobal,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

function isMulterUploadFile(value: unknown): value is Express.Multer.File {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  return 'buffer' in value || 'path' in value;
}

/**
 * Admin CMS for the homepage and specific-page banner carousels. Split out of
 * AdminService; routes stay on AdminController.
 */
@Injectable()
export class AdminBannerService {
  constructor(
    @InjectModel(Banner.name) private bannerModel: Model<Banner>,
    @InjectModel(ALL_BRAND_BANNER_MODEL)
    private allBrandBannerModel: Model<Banner>,
    @InjectModel(SPECIFIC_PAGE_BANNER_MODEL)
    private specificPageBannerModel: Model<Banner>,
    private readonly storedMediaService: StoredMediaService,
    private readonly countries: CountriesService,
  ) {}

  private async registeredCmsCodes(): Promise<readonly string[]> {
    return this.countries.listIso2Codes();
  }

  private async updateBanner(
    updateData: UpdateBannerHomeDto,
    model: Model<Banner>,
    mediaFolder: (typeof MEDIA_FOLDER)[keyof typeof MEDIA_FOLDER],
    successMessage: string,
    options: {
      fallbackModel?: Model<Banner>;
      deferMediaCleanup?: boolean;
      filter?: Record<string, unknown>;
      identity?: Record<string, unknown>;
      slotCount?: 3 | 5;
    } = {},
  ) {
    const filter = options.filter ?? {};
    const slotCount = options.slotCount ?? 5;
    let data = await model.findOne(filter).exec();
    const fallbackData = options.fallbackModel
      ? await options.fallbackModel.findOne().exec()
      : null;
    if (!data && fallbackData) {
      data = fallbackData;
    }
    const current = (data ?? {}) as Record<string, any>;
    const fallbackMedia = new Set<string>();
    if (fallbackData) {
      const fallback = fallbackData as unknown as Record<string, unknown>;
      for (let slot = 1; slot <= 5; slot += 1) {
        const reference = fallback[`image_${slot}`];
        if (typeof reference === 'string' && reference) {
          fallbackMedia.add(reference);
        }
      }
    }
    const stagedUploads: string[] = [];
    const replacedMedia = new Set<string>();
    const cleanupMedia = async (refs: Iterable<string>) => {
      await Promise.allSettled(
        Array.from(refs, (ref) => this.storedMediaService.deleteStored(ref)),
      );
    };

    const imageUpdates: Record<string, string | null> = {};
    for (let slot = 1; slot <= slotCount; slot += 1) {
      const imageKey = `image_${slot}` as const;
      const clearFlag =
        updateData[`clear_image_${slot}` as keyof UpdateBannerHomeDto] === true;
      const existing = current[imageKey];
      const upload = updateData[imageKey as keyof UpdateBannerHomeDto];

      if (clearFlag) {
        if (existing && !fallbackMedia.has(String(existing))) {
          if (options.deferMediaCleanup) {
            replacedMedia.add(String(existing));
          } else {
            await this.storedMediaService.deleteStored(String(existing));
          }
        }
        imageUpdates[imageKey] = null;
        continue;
      }

      if (isMulterUploadFile(upload)) {
        if (options.deferMediaCleanup) {
          try {
            const stored = await this.storedMediaService.upload(
              upload,
              mediaFolder,
            );
            stagedUploads.push(stored);
            imageUpdates[imageKey] = stored;
            if (existing && !fallbackMedia.has(String(existing))) {
              replacedMedia.add(String(existing));
            }
          } catch (error) {
            await cleanupMedia(stagedUploads);
            throw error;
          }
        } else {
          imageUpdates[imageKey] = await this.storedMediaService.replace(
            upload,
            mediaFolder,
            existing,
          );
        }
        continue;
      }

      if (existing !== undefined) {
        imageUpdates[imageKey] = existing;
      }
    }

    const resolveSlotLink = (value: unknown, existing: unknown) => {
      if (value === undefined || value === null) {
        return typeof existing === 'string' ? existing : '';
      }
      return String(value);
    };

    /*
     * #1412 follow-up — persist the destination discriminator.
     *
     * `updateBanner` used to drop `link_kind_N` entirely: the DTO validated it
     * and the schema declared it, but it never reached `$set`. An admin who
     * picked an in-app destination saw the choice revert to "paste a link" the
     * next time the slot was opened, because nothing had ever been written.
     *
     * Absent input keeps the stored kind (so a caller that omits the field
     * cannot silently downgrade a slot), and the `isBannerAppDestination`
     * guard is the safety net in both directions: a slot whose link is not a
     * routable destination can never stay `app`. That matters when a link is
     * repointed at a pasted URL without the kind being sent alongside it —
     * without the guard the stored `app` would outlive the destination and the
     * app would try to route to a URL.
     */
    const resolveSlotLinkKind = (
      value: unknown,
      existing: unknown,
      link: string,
    ) => {
      const provided =
        value === undefined || value === null || value === ''
          ? undefined
          : String(value);
      const stored =
        typeof existing === 'string' && existing ? existing : undefined;
      const next = provided ?? stored ?? DEFAULT_BANNER_LINK_KIND;
      return next === 'app' && !isBannerAppDestination(link)
        ? DEFAULT_BANNER_LINK_KIND
        : next;
    };

    const linkUpdates: Record<string, string> = {};
    for (let slot = 1; slot <= 5; slot += 1) {
      const linkKey = `link_${slot}`;
      const kindKey = `link_kind_${slot}`;
      const link = resolveSlotLink(
        updateData[linkKey as keyof UpdateBannerHomeDto],
        current[linkKey],
      );
      linkUpdates[linkKey] = link;
      linkUpdates[kindKey] = resolveSlotLinkKind(
        updateData[kindKey as keyof UpdateBannerHomeDto],
        current[kindKey],
        link,
      );
    }

    const payload: Record<string, any> = {
      ...(options.identity ?? {}),
      ...imageUpdates,
      ...linkUpdates,
      // preserve legacy schedule window if present on the old schema.
      start_date: current.start_date,
      end_date: current.end_date,
      // Persist the per-slot controls used by schedule/switch mechanics.
      enabled_1:
        updateData.enabled_1 === undefined
          ? current.enabled_1
          : updateData.enabled_1,
      enabled_2:
        updateData.enabled_2 === undefined
          ? current.enabled_2
          : updateData.enabled_2,
      enabled_3:
        updateData.enabled_3 === undefined
          ? current.enabled_3
          : updateData.enabled_3,
      enabled_4:
        updateData.enabled_4 === undefined
          ? current.enabled_4
          : updateData.enabled_4,
      enabled_5:
        updateData.enabled_5 === undefined
          ? current.enabled_5
          : updateData.enabled_5,
      start_date_1:
        updateData.start_date_1 === undefined
          ? current.start_date_1
          : updateData.start_date_1,
      start_date_2:
        updateData.start_date_2 === undefined
          ? current.start_date_2
          : updateData.start_date_2,
      start_date_3:
        updateData.start_date_3 === undefined
          ? current.start_date_3
          : updateData.start_date_3,
      start_date_4:
        updateData.start_date_4 === undefined
          ? current.start_date_4
          : updateData.start_date_4,
      start_date_5:
        updateData.start_date_5 === undefined
          ? current.start_date_5
          : updateData.start_date_5,
      end_date_1:
        updateData.end_date_1 === undefined
          ? current.end_date_1
          : updateData.end_date_1,
      end_date_2:
        updateData.end_date_2 === undefined
          ? current.end_date_2
          : updateData.end_date_2,
      end_date_3:
        updateData.end_date_3 === undefined
          ? current.end_date_3
          : updateData.end_date_3,
      end_date_4:
        updateData.end_date_4 === undefined
          ? current.end_date_4
          : updateData.end_date_4,
      end_date_5:
        updateData.end_date_5 === undefined
          ? current.end_date_5
          : updateData.end_date_5,
    };

    // Page-specific carousels have exactly three visible slots. Strip hidden
    // legacy home positions even when callers bypass the HTTP DTO.
    for (let slot = slotCount + 1; slot <= 5; slot += 1) {
      delete payload[`image_${slot}`];
      delete payload[`link_${slot}`];
      delete payload[`link_kind_${slot}`];
      delete payload[`enabled_${slot}`];
      delete payload[`start_date_${slot}`];
      delete payload[`end_date_${slot}`];
    }

    try {
      await model
        .findOneAndUpdate(
          filter,
          { $set: payload },
          { upsert: true, returnDocument: 'after' },
        )
        .exec();
    } catch (error) {
      if (options.deferMediaCleanup) {
        await cleanupMedia(stagedUploads);
      }
      throw error;
    }
    if (options.deferMediaCleanup) {
      await cleanupMedia(replacedMedia);
    }
    return { message: successMessage };
  }

  private async resolveHomeBannerWriteOptions(market?: string): Promise<{
    filter: Record<string, unknown>;
    identity: Record<string, unknown>;
  }> {
    const parsed = requireAdminCmsMarket(
      market,
      await this.registeredCmsCodes(),
    );
    if (parsed.kind === 'market') {
      return {
        filter: { market: parsed.code },
        identity: { market: parsed.code },
      };
    }
    const namedTh = await this.bannerModel.findOne({ market: 'TH' }).exec();
    if (namedTh) {
      return { filter: { _id: namedTh._id }, identity: {} };
    }
    const untagged = await this.bannerModel
      .findOne({ market: { $exists: false } })
      .exec();
    if (untagged) {
      return { filter: { _id: untagged._id }, identity: {} };
    }
    return { filter: { market: { $exists: false } }, identity: {} };
  }

  async updateBannerHome(
    updateData: UpdateBannerHomeDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
  ) {
    assertCanMutateGlobal(access);
    requireAdminCmsMarket(market, await this.registeredCmsCodes());
    return this.resolveHomeBannerWriteOptions(market).then(
      ({ filter, identity }) =>
        this.updateBanner(
          updateData,
          this.bannerModel,
          MEDIA_FOLDER.BANNER_HOME,
          'Update banner home success',
          { filter, identity },
        ),
    );
  }

  updateAllBrandBanner(
    updateData: UpdateBannerHomeDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    return this.updateSpecificPageBanner('all-brands', updateData, access);
  }

  async updateSpecificPageBanner(
    targetValue: string,
    updateData: UpdateSpecificPageBannerDto | UpdateBannerHomeDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
  ) {
    assertCanMutateGlobal(access);
    const target = requireSpecificPageBannerTarget(targetValue);
    const { filter, identity } =
      await this.resolveSpecificPageBannerWriteOptions(target, market);
    return this.updateBanner(
      updateData,
      this.specificPageBannerModel,
      MEDIA_FOLDER.BANNER_SPECIFIC_PAGE,
      `Update ${target} specific page banner success`,
      {
        deferMediaCleanup: true,
        fallbackModel:
          target === 'all-brands' ? this.allBrandBannerModel : undefined,
        filter,
        identity,
        slotCount: 3,
      },
    );
  }

  private async resolveSpecificPageBannerWriteOptions(
    target: string,
    market?: string,
  ): Promise<{
    filter: Record<string, unknown>;
    identity: Record<string, unknown>;
  }> {
    const parsed = requireAdminCmsMarket(
      market,
      await this.registeredCmsCodes(),
    );
    if (parsed.kind === 'market') {
      return {
        filter: { target, market: parsed.code },
        identity: { target, market: parsed.code },
      };
    }
    const namedTh = await this.specificPageBannerModel
      .findOne({ target, market: 'TH' })
      .exec();
    if (namedTh) {
      return { filter: { _id: namedTh._id }, identity: { target } };
    }
    const untagged = await this.specificPageBannerModel
      .findOne({ target, market: { $exists: false } })
      .exec();
    if (untagged) {
      return { filter: { _id: untagged._id }, identity: { target } };
    }
    return {
      filter: { target, market: { $exists: false } },
      identity: { target },
    };
  }

  async getBannerHome(market?: string) {
    const registered = await this.registeredCmsCodes();
    requireAdminCmsMarket(market, registered);
    const parsed = parsePublicCountryQuery(
      market === undefined || market.trim() === '' ? undefined : market,
      registered,
    );
    if (parsed.kind === 'empty') {
      return null;
    }
    if (parsed.kind === 'market') {
      return this.bannerModel.findOne({ market: parsed.code }).exec();
    }
    const namedTh = await this.bannerModel.findOne({ market: 'TH' }).exec();
    if (namedTh) {
      return namedTh;
    }
    return this.bannerModel.findOne({ market: { $exists: false } }).exec();
  }

  async getAllBrandBanner() {
    return this.getSpecificPageBanner('all-brands');
  }

  async getSpecificPageBanner(targetValue: string, market?: string) {
    const target = requireSpecificPageBannerTarget(targetValue);
    const registered = await this.registeredCmsCodes();
    requireAdminCmsMarket(market, registered);
    const parsed = parsePublicCountryQuery(
      market === undefined || market.trim() === '' ? undefined : market,
      registered,
    );
    if (parsed.kind === 'empty') {
      return null;
    }
    if (parsed.kind === 'market') {
      return this.specificPageBannerModel
        .findOne({ target, market: parsed.code })
        .exec();
    }
    const namedTh = await this.specificPageBannerModel
      .findOne({ target, market: 'TH' })
      .exec();
    if (namedTh) {
      return namedTh;
    }
    const untagged = await this.specificPageBannerModel
      .findOne({ target, market: { $exists: false } })
      .exec();
    if (untagged || target !== 'all-brands') {
      return untagged;
    }
    return this.allBrandBannerModel.findOne().exec();
  }
}
