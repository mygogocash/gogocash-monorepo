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
  MAX_APP_OPEN_POPUPS,
  selectActiveAppOpenPopups,
  type AppOpenPopup,
  type AppOpenPopupDuration,
  type AppOpenPopupMediaUploadResponse,
  type AppOpenPopupSetResponse,
} from './app-open-popup.contract';
import type {
  AppOpenPopupItemDto,
  ReplaceAppOpenPopupsDto,
} from './dto/app-open-popup.dto';
import {
  APP_OPEN_POPUP_SET_KEY,
  AppOpenPopupSet,
} from './schemas/app-open-popup.schema';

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
  };
}

@Injectable()
export class AppOpenPopupService {
  constructor(
    @InjectModel(AppOpenPopupSet.name)
    private readonly setModel: Model<AppOpenPopupSet>,
    private readonly storedMedia: StoredMediaService,
  ) {}

  private async readSet(): Promise<AppOpenPopup[]> {
    const doc = await this.setModel
      .findOne({ key: APP_OPEN_POPUP_SET_KEY })
      .lean()
      .exec();
    const rows = Array.isArray((doc as { popups?: unknown } | null)?.popups)
      ? ((doc as { popups: StoredPopupRow[] }).popups ?? [])
      : [];
    // Deliberately NOT capped at MAX_APP_OPEN_POPUPS here. Writes are capped at
    // the DTO boundary, so an over-filled document can only come from a manual
    // Mongo edit — and truncating on read would (a) hide the overflow from the
    // admin who has to fix it and (b) silently drop a LIVE popup that happens to
    // sort late. `getActive` applies the cap after filtering instead.
    return rows.map(toContract).sort((a, b) => a.order - b.order);
  }

  /** Admin view: the whole set, including disabled and expired entries. */
  async getAll(): Promise<AppOpenPopupSetResponse> {
    return { popups: await this.readSet() };
  }

  /** Replace-set. The posted array IS the new list; anything absent is gone. */
  async replaceAll(
    dto: ReplaceAppOpenPopupsDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<AppOpenPopupSetResponse> {
    assertCanMutateGlobal(access);
    const popups = dto.popups.slice(0, MAX_APP_OPEN_POPUPS).map(toStored);
    const doc = await this.setModel
      .findOneAndUpdate(
        { key: APP_OPEN_POPUP_SET_KEY },
        { $set: { popups } },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      )
      .lean()
      .exec();
    const rows = Array.isArray((doc as { popups?: unknown } | null)?.popups)
      ? ((doc as { popups: StoredPopupRow[] }).popups ?? [])
      : [];
    return { popups: rows.map(toContract).sort((a, b) => a.order - b.order) };
  }

  /**
   * Public view: only popups inside their Asia/Bangkok active window.
   *
   * `now` is injectable so the boundary is testable without faking the clock.
   */
  async getActive(now: Date = new Date()): Promise<AppOpenPopupSetResponse> {
    const popups = await this.readSet();
    return { popups: selectActiveAppOpenPopups(popups, now) };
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
