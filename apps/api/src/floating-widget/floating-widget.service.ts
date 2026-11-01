import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model } from 'mongoose';
import {
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  FLOATING_WIDGET_MOTIONS,
  FLOATING_WIDGET_PRIORITY_MAX,
  MAX_FLOATING_WIDGETS,
  SEEDED_COUNTRY_CODES,
  parseIso2,
  shouldAppendPublicCmsCountryQuery,
  validateFloatingWidgetSet,
  type FloatingWidgetInput,
  type FloatingWidgetMediaUploadResponse,
  type FloatingWidgetReplaceSetRequest,
  type FloatingWidgetResponse,
  type FloatingWidgetSetResponse,
  type FloatingWidgetSetValidation,
} from '@gogocash/contracts';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  assertCanMutateGlobal,
  assertInScope,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { assertNotPartnerTrackingUrl } from 'src/affiliate/partner-tracking-url';
import { CountriesService } from 'src/countries/countries.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import {
  ADMIN_CMS_MARKET_REQUIRED_MESSAGE,
  parsePublicCountryQuery,
  requireAdminCmsMarket,
} from 'src/utils/strict-cms-market';

import { isFloatingWidgetEnabled } from './floating-widget-enabled';
import {
  floatingWidgetUploadFolder,
  isFloatingWidgetMediaUrl,
  resolveFloatingWidgetMediaHost,
  resolveFloatingWidgetUpload,
  sniffFloatingWidgetImage,
  type FloatingWidgetMediaSlot,
  type FloatingWidgetUploadKind,
} from './floating-widget-media';
import {
  selectActiveFloatingWidget,
  toAdminFloatingWidget,
  toStoredFloatingWidget,
  type StoredFloatingWidgetRow,
} from './floating-widget.mapping';
import { FloatingWidgetSet } from './schemas/floating-widget-set.schema';

const TH = 'TH';

type WidgetReason = Exclude<
  FloatingWidgetSetValidation,
  { ok: true } | { reason: 'not_array' | 'too_many' }
>['reason'];

const REASON_MESSAGES: Record<WidgetReason, (field: string) => string> = {
  not_object: (w) => `${w} must be an object`,
  invalid_widget_id: (w) =>
    `${w}.widgetId must be 1-64 characters of A-Z, a-z, 0-9, hyphen or underscore`,
  invalid_enabled: (w) => `${w}.enabled must be true or false`,
  invalid_priority: (w) =>
    `${w}.priority must be a whole number from 0 to ${FLOATING_WIDGET_PRIORITY_MAX}`,
  invalid_label: (w) =>
    `${w}.label must be 1-${FLOATING_WIDGET_LABEL_MAX_LENGTH} characters and not blank`,
  invalid_image: (w) => `${w}.imageStaticUrl must be an https URL`,
  invalid_animated_image: (w) =>
    `${w}.imageAnimatedUrl must be an https URL, or null for no animation`,
  invalid_motion: (w) =>
    `${w}.motion must be one of: ${FLOATING_WIDGET_MOTIONS.join(', ')}`,
  invalid_appearance: (w) =>
    `${w}.appearance requires a 48, 64 or 80 dp size, a supported shape and a starting corner`,
  invalid_link: (w) =>
    `${w}.link must be a known in-app destination (for example quest or shop:<id>) or an https URL`,
  invalid_window: (w) =>
    `${w} has an invalid window: startsAt must be before endsAt, both with a Z or ±hh:mm offset`,
  duplicate_widget_id: (w) =>
    `${w}.widgetId duplicates another widget in the set`,
};

function setValidationMessage(
  result: Exclude<FloatingWidgetSetValidation, { ok: true }>,
): string {
  // `in` narrowing: the API compiles with strict:false, where literal
  // discriminant narrowing by elimination is unreliable.
  if ('index' in result) {
    return REASON_MESSAGES[result.reason](`widgets[${result.index}]`);
  }
  return result.reason === 'not_array'
    ? 'widgets must be an array'
    : `widgets must contain at most ${MAX_FLOATING_WIDGETS} entries`;
}

function rowsOf(doc: unknown): StoredFloatingWidgetRow[] {
  const widgets = (doc as { widgets?: unknown } | null)?.widgets;
  return Array.isArray(widgets) ? (widgets as StoredFloatingWidgetRow[]) : [];
}

function mediaHostMessage(
  field: string,
  slot: FloatingWidgetMediaSlot,
): string {
  return `${field} must be a ${slot} image uploaded to the GoGoCash media host through POST /admin/floating-widget/media`;
}

/**
 * v2 Home floating widget (plan D11/D12): one replace-set of at most three
 * widgets per market, and a public read of the single live one.
 *
 * Mirrors `AppOpenPopupService` for market resolution and fallback. Unlike the
 * popup, writes are market-scoped for country admins, except the TH set: it is
 * also what registered markets without a set of their own read, so writing it
 * takes the popup's HQ/region rule. Every set write and its admin activity
 * row commit in one transaction.
 */
@Injectable()
export class FloatingWidgetService {
  constructor(
    @InjectModel(FloatingWidgetSet.name)
    private readonly setModel: Model<FloatingWidgetSet>,
    private readonly storedMedia: StoredMediaService,
    private readonly r2ObjectStorage: R2ObjectStorageService,
    private readonly countries: CountriesService,
    private readonly activity: AdminActivityService,
    @InjectConnection()
    private readonly connection: Connection,
  ) {}

  /**
   * `GET /floating-widget`. Flag off answers `{ widget: null }` before any
   * I/O. `now` is injectable so window boundaries are testable.
   */
  async getActive(
    country?: string,
    now: Date = new Date(),
  ): Promise<FloatingWidgetResponse> {
    if (!isFloatingWidgetEnabled()) return { widget: null };
    const rows = await this.readRowsForPublic(country);
    return {
      widget: selectActiveFloatingWidget(
        rows,
        now,
        resolveFloatingWidgetMediaHost(),
      ),
    };
  }

  /** Admin view: the whole set, including disabled and expired widgets. */
  async getSet(
    market: string,
    access: AdminGeoAccess,
  ): Promise<FloatingWidgetSetResponse> {
    const code = await this.requireAdminMarket(market, access);
    const doc = await this.findSet(code);
    return { market: code, widgets: rowsOf(doc).map(toAdminFloatingWidget) };
  }

  /** Replace-set: the posted array IS the new set; anything absent is gone. */
  async replaceSet(
    market: string,
    request: FloatingWidgetReplaceSetRequest,
    actor: AdminActor,
    access: AdminGeoAccess,
  ): Promise<FloatingWidgetSetResponse> {
    const code = await this.requireAdminMarket(market, access);
    // The TH set is the shared fallback (`readRowsForPublic`), so a TH-only
    // country team must not be able to publish to other markets through it.
    if (code === TH) assertCanMutateGlobal(access);
    const widgets = this.validatedWidgets(request.widgets);
    const stored = widgets.map(toStoredFloatingWidget);
    const enabledCount = stored.filter((widget) => widget.enabled).length;

    // One transaction: the set never changes without its forensic row, and
    // `previous_widget_ids` is the set this write actually replaced.
    const doc = await this.inTransaction(async (session) => {
      const previous = await this.findSet(code, session);
      // Legacy clients replace the set without appearance. Preserve by stable
      // id inside the same transaction; explicit null remains a reset.
      const previousById = new Map(
        rowsOf(previous).map((row) => [row.widget_id, row]),
      );
      const merged = stored.map((row) => {
        const old = previousById.get(row.widget_id);
        return row.appearance === undefined && old?.appearance !== undefined
          ? { ...row, appearance: old.appearance }
          : row;
      });
      const saved = await this.setModel
        .findOneAndUpdate(
          { key: code },
          { $set: { key: code, market: code, widgets: merged } },
          {
            session,
            upsert: true,
            returnDocument: 'after',
            runValidators: true,
            setDefaultsOnInsert: true,
          },
        )
        .lean()
        .exec();

      await this.activity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'floating_widget.replaced',
          entity_type: 'floating_widget_set',
          entity_id: code,
          summary: `Replaced the ${code} floating widget set: ${stored.length} widget(s), ${enabledCount} enabled.`,
          // Ids and enums only: no labels, links or media URLs in the audit
          // trail.
          metadata: {
            market: code,
            widget_count: stored.length,
            enabled_count: enabledCount,
            widget_ids: stored.map((widget) => widget.widget_id),
            previous_widget_ids: rowsOf(previous)
              .map((row) => row.widget_id)
              .filter((id): id is string => typeof id === 'string'),
            link_kinds: stored.map((widget) => widget.link_kind),
            motions: stored.map((widget) => widget.motion),
          },
        },
        session,
      );
      return saved;
    });

    return { market: code, widgets: rowsOf(doc).map(toAdminFloatingWidget) };
  }

  /**
   * `POST /admin/floating-widget/media`. The format comes from the bytes. A
   * still image goes through the shared optimising pipeline; an animated one
   * is stored byte-identical, because the optimiser re-encodes WebP from its
   * first frame and would silently drop the animation.
   */
  async uploadMedia(
    file: Express.Multer.File | undefined,
    requestedKind: FloatingWidgetUploadKind | undefined,
    actor: AdminActor,
  ): Promise<FloatingWidgetMediaUploadResponse> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('An image file is required.');
    }
    const image = sniffFloatingWidgetImage(file.buffer);
    if (!image) {
      throw new BadRequestException('Upload a PNG, WebP or GIF image.');
    }
    const bytes = file.buffer.length;
    const resolution = resolveFloatingWidgetUpload(requestedKind, image, bytes);
    if (resolution.ok === false) {
      throw new BadRequestException(resolution.message);
    }

    // Each slot has its own folder, and a save only accepts a URL inside the
    // folder of its slot (`isFloatingWidgetMediaUrl`), which binds every saved
    // image to the checks above.
    const url =
      resolution.kind === 'animated'
        ? (
            await this.r2ObjectStorage.uploadFile(
              {
                ...file,
                mimetype: image.mimeType,
                originalname: `floating-widget-animated.${image.extension}`,
                size: bytes,
              },
              floatingWidgetUploadFolder('animated'),
              'public',
            )
          ).publicUrl
        : // Stored under `floatingWidgetUploadFolder('static')`, the
          // floating-widget media folder.
          await this.storedMedia.upload(
            { ...file, mimetype: image.mimeType },
            MEDIA_FOLDER.FLOATING_WIDGET,
          );

    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'floating_widget.media_uploaded',
      entity_type: 'floating_widget_media',
      summary: `Uploaded a ${resolution.kind} floating widget image (${image.format}, ${bytes} bytes).`,
      metadata: { kind: resolution.kind, format: image.format, bytes },
    });

    return { url };
  }

  /**
   * The contract's save-time rules (the same function the admin form runs)
   * plus the server-only media check: each image must sit in its own slot's
   * upload folder on the media host. `''` for the animated image means
   * "none".
   */
  private validatedWidgets(input: unknown): FloatingWidgetInput[] {
    const widgets = Array.isArray(input)
      ? input.map((widget: FloatingWidgetInput) => ({
          ...widget,
          imageAnimatedUrl:
            widget?.imageAnimatedUrl === ''
              ? null
              : (widget?.imageAnimatedUrl ?? null),
        }))
      : input;
    const result = validateFloatingWidgetSet(widgets);
    if (result.ok === false) {
      throw new BadRequestException(setValidationMessage(result));
    }
    const valid = widgets as FloatingWidgetInput[];
    const host = resolveFloatingWidgetMediaHost();
    valid.forEach((widget, index) => {
      // #4938 — external destinations must not be a partner tracking hop.
      if (widget.link?.kind === 'external') {
        assertNotPartnerTrackingUrl(widget.link.url);
      }
      if (!isFloatingWidgetMediaUrl(widget.imageStaticUrl, host, 'static')) {
        throw new BadRequestException(
          mediaHostMessage(`widgets[${index}].imageStaticUrl`, 'static'),
        );
      }
      if (
        widget.imageAnimatedUrl !== null &&
        !isFloatingWidgetMediaUrl(widget.imageAnimatedUrl, host, 'animated')
      ) {
        throw new BadRequestException(
          mediaHostMessage(`widgets[${index}].imageAnimatedUrl`, 'animated'),
        );
      }
    });
    return valid;
  }

  /**
   * Admin `:market`: TH or a registered CMS market, inside the caller's geo
   * scope. Blank is refused (unlike the popup's query param, a path segment
   * never legitimately means "TH").
   */
  private async requireAdminMarket(
    market: string,
    access: AdminGeoAccess,
  ): Promise<string> {
    if (!parseIso2(market)) {
      throw new BadRequestException(ADMIN_CMS_MARKET_REQUIRED_MESSAGE);
    }
    const registered = await this.countries.listIso2Codes();
    const parsed = requireAdminCmsMarket(market, registered);
    const code = parsed.kind === 'th' ? TH : parsed.code;
    assertInScope([code], access.countrySet);
    return code;
  }

  /**
   * Same resolution as the app-open popup feed: omitted/blank/TH → the TH
   * set; a CMS market reads only its own set and stays empty without one; a
   * registered browse region without a set keeps the Thai read; anything
   * unregistered or malformed is empty. No cross-border leak.
   */
  private async readRowsForPublic(
    country?: string,
  ): Promise<StoredFloatingWidgetRow[]> {
    const registered = await this.publicRegisteredCodes();
    const parsed = parsePublicCountryQuery(country, registered);
    if (parsed.kind === 'empty') return [];
    if (parsed.kind === 'market') {
      const doc = await this.findSet(parsed.code);
      if (doc) return rowsOf(doc);
      if (shouldAppendPublicCmsCountryQuery(parsed.code)) return [];
    }
    return rowsOf(await this.findSet(TH));
  }

  /**
   * The public read must not 500 on a registry blip, so it falls back to the
   * compiled seed (the popup feed's policy). Admin paths fail loud instead.
   */
  private async publicRegisteredCodes(): Promise<readonly string[]> {
    try {
      return await this.countries.listIso2Codes();
    } catch {
      return SEEDED_COUNTRY_CODES;
    }
  }

  private findSet(code: string, session?: ClientSession): Promise<unknown> {
    const query = this.setModel.findOne({ key: code });
    if (session) query.session(session);
    return query.lean().exec();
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
