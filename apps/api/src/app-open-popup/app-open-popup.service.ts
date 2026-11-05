import { BadRequestException, Injectable } from '@nestjs/common';
import {
  HQ_ACCESS,
  assertCanMutateGlobal,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model } from 'mongoose';

import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { StoredMediaService } from 'src/media/stored-media.service';

import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_TIMEZONE,
  MAX_APP_OPEN_POPUPS,
  normalizeAppOpenPopupPlatforms,
  selectActiveAppOpenPopups,
  type AppOpenPopup,
  type AppOpenPopupDuration,
  type AppOpenPopupMediaUploadResponse,
  type AppOpenPopupPlatform,
  type AppOpenPopupSetResponse,
} from './app-open-popup.contract';
import {
  countryByIso2,
  countryTimezone,
  SEEDED_COUNTRY_CODES,
  shouldAppendPublicCmsCountryQuery,
} from '@gogocash/contracts';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  auditActivityValue,
  summarizeActivityChanges,
} from 'src/admin/activity/admin-activity-changes';
import { CountriesService } from 'src/countries/countries.service';
import type {
  AppOpenPopupItemDto,
  ReplaceAppOpenPopupsDto,
} from './dto/app-open-popup.dto';
import {
  APP_OPEN_POPUP_SET_KEY,
  AppOpenPopupSet,
} from './schemas/app-open-popup.schema';
import {
  parsePublicCountryQuery,
  requireAdminCmsMarket,
  type AdminCmsMarket,
} from 'src/utils/strict-cms-market';

/** The persisted row shape. Mirrors AppOpenPopupItem, but plain (post-`.lean()`). */
type StoredPopupRow = {
  popup_id?: unknown;
  order?: unknown;
  image_desktop?: unknown;
  image_mobile?: unknown;
  link?: unknown;
  duration?: unknown;
  start_date?: unknown;
  end_forever?: unknown;
  end_date?: unknown;
  enabled?: unknown;
  platforms?: unknown;
};

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asDuration(value: unknown): AppOpenPopupDuration {
  return APP_OPEN_POPUP_DURATIONS.includes(value as AppOpenPopupDuration)
    ? (value as AppOpenPopupDuration)
    : '5';
}

/**
 * Storage row -> wire contract.
 *
 * Defensive rather than trusting: this collection predates nothing, but a
 * hand-edited document or a future schema change must not produce `undefined`
 * where the contract promises a string — the app renders these directly.
 */
function toContract(row: StoredPopupRow, index: number): AppOpenPopup {
  const order = Number(row.order);
  return {
    id: asTrimmedString(row.popup_id) || `pop-${index + 1}`,
    order: Number.isFinite(order) && order > 0 ? order : index + 1,
    imageDesktop: asTrimmedString(row.image_desktop),
    imageMobile: asTrimmedString(row.image_mobile),
    link: asTrimmedString(row.link),
    duration: asDuration(row.duration),
    startDate: asTrimmedString(row.start_date),
    endForever: row.end_forever !== false,
    endDate: asTrimmedString(row.end_date),
    enabled: row.enabled !== false,
    // Rows saved before #5117 have no field and read as every platform.
    platforms: normalizeAppOpenPopupPlatforms(row.platforms),
  };
}

/**
 * Wire input -> storage row. `order` comes from array position, never the
 * client, so display sequence has exactly one source of truth.
 */
function toStored(item: AppOpenPopupItemDto, index: number) {
  const endForever = item.endForever;
  return {
    popup_id: asTrimmedString(item.id) || `pop-${randomUUID()}`,
    order: index + 1,
    image_desktop: asTrimmedString(item.imageDesktop),
    image_mobile: asTrimmedString(item.imageMobile),
    link: asTrimmedString(item.link),
    duration: asDuration(item.duration),
    start_date: asTrimmedString(item.startDate),
    end_forever: endForever,
    // endForever wins, so a stale endDate can never resurrect as an expiry the
    // operator has already switched off.
    end_date: endForever ? '' : asTrimmedString(item.endDate),
    enabled: item.enabled,
    platforms: normalizeAppOpenPopupPlatforms(item.platforms),
  };
}

@Injectable()
export class AppOpenPopupService {
  constructor(
    @InjectModel(AppOpenPopupSet.name)
    private readonly setModel: Model<AppOpenPopupSet>,
    private readonly storedMedia: StoredMediaService,
    private readonly countries: CountriesService,
    private readonly adminActivity: AdminActivityService,
  ) {}

  private rowsFromDoc(doc: { popups?: unknown } | null): AppOpenPopup[] {
    const rows = Array.isArray(doc?.popups)
      ? (doc.popups as StoredPopupRow[])
      : [];
    // Deliberately NOT capped at MAX_APP_OPEN_POPUPS here. Writes are capped at
    // the DTO boundary, so an over-filled document can only come from a manual
    // Mongo edit — and truncating on read would (a) hide the overflow from the
    // admin who has to fix it and (b) silently drop a LIVE popup that happens to
    // sort late. `getActive` applies the cap after filtering instead.
    return rows.map(toContract).sort((a, b) => a.order - b.order);
  }

  private async readThSet(): Promise<AppOpenPopup[]> {
    const namedTh = await this.setModel.findOne({ market: 'TH' }).lean().exec();
    if (namedTh) {
      return this.rowsFromDoc(namedTh as { popups?: unknown });
    }
    const legacy = await this.setModel
      .findOne({ key: APP_OPEN_POPUP_SET_KEY })
      .lean()
      .exec();
    return this.rowsFromDoc(legacy as { popups?: unknown } | null);
  }

  /**
   * Registry codes for the public feed. Falls back to the compiled seed when
   * the country collection is unreachable, for the same reason
   * `timezoneForPublicCountry` swallows a failed `list()`: the popup feed is an
   * unauthenticated read that must not 500 on a registry blip. Admin paths call
   * `listIso2Codes` directly and still fail loud.
   */
  private async publicRegisteredCodes(): Promise<readonly string[]> {
    try {
      return await this.countries.listIso2Codes();
    } catch {
      return SEEDED_COUNTRY_CODES;
    }
  }

  private async readSetForPublic(
    country?: string,
  ): Promise<AppOpenPopup[] | null> {
    const registered = await this.publicRegisteredCodes();
    const parsed = parsePublicCountryQuery(country, registered);
    if (parsed.kind === 'empty') {
      return [];
    }
    if (parsed.kind === 'market') {
      const doc = await this.setModel
        .findOne({ market: parsed.code })
        .lean()
        .exec();
      if (doc) {
        return this.rowsFromDoc(doc as { popups?: unknown });
      }
      // Same policy as home banners: CMS tenants stay empty; ISO-seed
      // picker chrome keeps the Thai public read.
      if (shouldAppendPublicCmsCountryQuery(parsed.code)) {
        return [];
      }
    }
    return this.readThSet();
  }

  private async readSetForAdmin(market?: string): Promise<AppOpenPopup[]> {
    const registered = await this.countries.listIso2Codes();
    const parsed = requireAdminCmsMarket(market, registered);
    if (parsed.kind === 'market') {
      const doc = await this.setModel
        .findOne({ market: parsed.code })
        .lean()
        .exec();
      return this.rowsFromDoc(doc as { popups?: unknown } | null);
    }
    return this.readThSet();
  }

  /** Admin view: the whole set, including disabled and expired entries. */
  async getAll(market?: string): Promise<AppOpenPopupSetResponse> {
    return { popups: await this.readSetForAdmin(market) };
  }

  /** Replace-set. The posted array IS the new list; anything absent is gone. */
  async replaceAll(
    dto: ReplaceAppOpenPopupsDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
    actor?: AdminActor,
  ): Promise<AppOpenPopupSetResponse> {
    assertCanMutateGlobal(access);
    const registered = await this.countries.listIso2Codes();
    const parsed: AdminCmsMarket = requireAdminCmsMarket(market, registered);
    const previousPopups = await this.readSetForAdmin(market);
    const popups = dto.popups.slice(0, MAX_APP_OPEN_POPUPS).map(toStored);

    const doc =
      parsed.kind === 'market'
        ? await this.setModel
            .findOneAndUpdate(
              { key: parsed.code, market: parsed.code },
              { $set: { key: parsed.code, market: parsed.code, popups } },
              { upsert: true, returnDocument: 'after' },
            )
            .lean()
            .exec()
        : await this.replaceThSet(popups);

    const nextPopups = this.rowsFromDoc(doc as { popups?: unknown } | null);
    if (actor?.id) {
      const from = auditActivityValue(previousPopups);
      const to = auditActivityValue(nextPopups);
      if (JSON.stringify(from) !== JSON.stringify(to)) {
        const changes = [{ field: 'popups', from, to }];
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'app_open_popups.replaced',
          entity_type: 'app_open_popups',
          entity_id: parsed.kind === 'market' ? parsed.code : 'TH',
          summary: summarizeActivityChanges(changes),
          metadata: {
            ...(parsed.kind === 'market' ? { market: parsed.code } : {}),
            changes,
          },
        });
      }
    }

    return {
      popups: nextPopups,
    };
  }

  private async replaceThSet(popups: ReturnType<typeof toStored>[]) {
    const namedTh = await this.setModel.findOne({ market: 'TH' }).lean().exec();
    if (namedTh) {
      return this.setModel
        .findOneAndUpdate(
          { _id: (namedTh as { _id: unknown })._id },
          { $set: { popups } },
          { returnDocument: 'after' },
        )
        .lean()
        .exec();
    }
    return this.setModel
      .findOneAndUpdate(
        { key: APP_OPEN_POPUP_SET_KEY },
        { $set: { popups } },
        {
          upsert: true,
          returnDocument: 'after',
          setDefaultsOnInsert: true,
        },
      )
      .lean()
      .exec();
  }

  /**
   * Public view: only popups inside the country's timezone window.
   * TH / omitted query stay Asia/Bangkok. Quest TZ is not this function.
   *
   * #5117: with a `platform`, only popups marked for it. Without one, every
   * active popup. The public route passes the query's platform, or else the
   * one a native-app User-Agent names (`appOpenPopupPlatformFromUserAgent`).
   *
   * `now` is injectable so the boundary is testable without faking the clock.
   */
  async getActive(
    now: Date = new Date(),
    country?: string,
    platform?: AppOpenPopupPlatform,
  ): Promise<AppOpenPopupSetResponse> {
    const popups = await this.readSetForPublic(country);
    const timezone = await this.timezoneForPublicCountry(country);
    return {
      popups: selectActiveAppOpenPopups(popups ?? [], now, timezone, platform),
    };
  }

  private async timezoneForPublicCountry(country?: string): Promise<string> {
    const registered = await this.publicRegisteredCodes();
    const parsed = parsePublicCountryQuery(country, registered);
    if (parsed.kind === 'empty') return APP_OPEN_POPUP_TIMEZONE;
    const iso2 = parsed.kind === 'market' ? parsed.code : 'TH';
    try {
      const { countries } = await this.countries.list();
      return countryByIso2(iso2, countries)?.timezone ?? countryTimezone(iso2);
    } catch {
      // Popup feed must not 500 if the registry is unreachable. Compiled
      // timezone is the same as a successful list() on a stock seed.
      return countryTimezone(iso2);
    }
  }

  /**
   * Artwork upload. Delegates to the SAME StoredMediaService path the banner
   * and quest uploads use — optimise, put to R2, archive the original — so
   * popups inherit the width cap, CDN purge, and originals archive for free.
   */
  async uploadArtwork(
    file: Express.Multer.File,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<AppOpenPopupMediaUploadResponse> {
    assertCanMutateGlobal(access);
    if (!file) {
      throw new BadRequestException('An image file is required');
    }
    const url = await this.storedMedia.upload(
      file,
      MEDIA_FOLDER.APP_OPEN_POPUPS,
    );
    return { url };
  }
}
