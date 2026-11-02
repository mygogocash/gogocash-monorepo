/**
 * #4537: the brand history line the system writes when the program members
 * get changes by itself. Customers get the first program in the country's
 * order that can serve them (`programInUse`), read live, so the switch itself
 * needs no write. What the founder asked for on top is that the history says
 * it happened and why ("Every change shows in the history in the drawing's
 * words, system changes marked with the reason").
 *
 * How it is noticed: each saved order keeps `in_use_offer_id`, the program
 * members got when it was last looked at. Every change that can stop or
 * start a program (a partner pause or return, an admin switch, approve,
 * reject or delete, "Partner allows cashback", the brand switch) already
 * writes an activity row; this service hears those rows (in the API and the
 * worker, which boot the same module graph), works out the program in use
 * again, and when it differs writes one line marked as the system. The
 * snapshot is moved on only where it still holds the old program, so two
 * processes hearing the same pause write one line between them.
 *
 * Not heard: taps failing below the circuit's hide (no activity row), so such
 * a takeover is written with the next change the brand hears.
 */
import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Brand, type BrandProgramOrder } from 'src/brand/schemas/brand.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import { activityGeoMetadata, HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  BRAND_PAGE_OFFER_FIELDS,
  programmeView,
  serving,
  type ProgrammeOffer,
  type ProgrammeView,
} from './brand-page.util';
import {
  countryName,
  countryOrder,
  placeWord,
  programInUse,
  savedOrderFor,
} from './program-order.util';

/** The system's line in the brand history. */
export const TAKEOVER_ACTION = 'brand.program_order.took_over';

/** Activity rows written after a change that can stop or start a program. */
const TAKEOVER_TRIGGERS: ReadonlySet<string> = new Set([
  'catalogue.brand_hidden',
  'catalogue.brand_returned',
  'offer.updated',
  'offer.approved',
  'offer.rejected',
  'offer.deleted',
  'offer.cashback_allowed.updated',
  'programme.auto_live.applied',
  'brand.switched_off',
  'brand.switched_on',
  'brand.grouping.applied',
  'brand.grouping.undone',
]);

const SYSTEM_ACTOR = { id: 'program-order', label: 'Program order' };

const TAKEOVER_OFFER_FIELDS = `${BRAND_PAGE_OFFER_FIELDS} partner_hidden_reason`;

export type TakeoverReason =
  | 'paused_by_partner'
  | 'taps_failing'
  | 'switched_off'
  | 'cashback_not_allowed'
  | 'cashback_unanswered'
  | 'rejected'
  | 'waiting_for_review'
  | 'gone'
  | 'works_again'
  | 'none_in_use'
  | 'order_changed';

const WHY: Partial<Record<TakeoverReason, (program: string) => string>> = {
  paused_by_partner: (p) => `${p} was paused by the partner`,
  taps_failing: (p) => `Taps on ${p} kept failing`,
  switched_off: (p) => `${p} was switched off`,
  cashback_not_allowed: (p) => `The partner does not allow cashback on ${p}`,
  cashback_unanswered: (p) =>
    `"Partner allows cashback" is not answered on ${p}`,
  rejected: (p) => `${p} was rejected`,
  waiting_for_review: (p) => `${p} is waiting for review`,
};

/**
 * The line in the drawing's words: "Shopee TH - App was paused by the
 * partner, so Shopee TH - CPS (2nd) took over in Thailand".
 */
export function takeoverSummary(input: {
  country: string;
  /** The program members got before; null when none could serve. */
  previous: string | null;
  /** The program members get now; null when none can serve. */
  next: string | null;
  nextPlace: number | null;
  reason: TakeoverReason;
}): string {
  const where = countryName(input.country);
  const before = input.previous ?? 'The program in use';
  const now = input.next
    ? `${input.next} (${placeWord(input.nextPlace ?? 0)})`
    : null;
  const nobody = `no other program in ${where} can take over`;
  switch (input.reason) {
    case 'works_again':
      return `${now} works again, so it took over from ${before} in ${where}`;
    case 'none_in_use':
      return `${now} took over in ${where}, where no program was in use`;
    case 'order_changed':
      return `${now} is in use in ${where} (was ${before})`;
    case 'gone':
      return now
        ? `${before} no longer works in ${where}, so ${now} took over`
        : `${before} no longer works in ${where}, and ${nobody}`;
    default: {
      const why = (WHY[input.reason] ?? ((p: string) => p))(before);
      return now
        ? `${why}, so ${now} took over in ${where}`
        : `${why}, and ${nobody}`;
    }
  }
}

/** Why the program members got before is no longer the one. */
function reasonFor(
  order: readonly string[],
  previousId: string | null,
  nextId: string | null,
  here: ReadonlyMap<string, ProgrammeView>,
  hiddenReason: unknown,
): TakeoverReason {
  if (!previousId) return 'none_in_use';
  const before = here.get(previousId);
  if (!before) return 'gone';
  if (nextId && order.indexOf(nextId) < order.indexOf(previousId)) {
    return 'works_again';
  }
  if (before.state === 'hidden_by_partner') {
    return hiddenReason === 'mint_failures'
      ? 'taps_failing'
      : 'paused_by_partner';
  }
  if (before.taps_failing) return 'taps_failing';
  switch (before.state) {
    case 'inactive':
      return 'switched_off';
    case 'cashback_not_allowed':
      return 'cashback_not_allowed';
    case 'rejected':
      return 'rejected';
    case 'pending_review':
      return 'waiting_for_review';
    default:
      return before.cashback_answered === true
        ? 'order_changed'
        : 'cashback_unanswered';
  }
}

/** The fields of an activity row this service reads. */
export type TakeoverEvent = {
  action: string;
  entity_type: string;
  entity_id?: string;
  metadata?: Record<string, unknown>;
};

type StoredOrder = BrandProgramOrder & {
  in_use_offer_id?: Types.ObjectId | null;
};
type OrderBrand = {
  _id: Types.ObjectId;
  brand_name?: string;
  program_orders?: StoredOrder[];
};
type TakeoverOffer = ProgrammeOffer & {
  _id: Types.ObjectId;
  partner_hidden_reason?: unknown;
};

@Injectable()
export class ProgramTakeoverService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProgramTakeoverService.name);
  private stopListening: (() => void) | null = null;
  /** Brands being checked; `again` asks for one more check after this one. */
  private readonly running = new Map<string, { again: boolean }>();
  private readonly pending = new Set<Promise<void>>();

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    private readonly activity: AdminActivityService,
  ) {}

  onModuleInit(): void {
    this.stopListening = this.activity.onAppended((event) => this.heard(event));
  }

  /** Stops hearing new rows, then lets the checks already started finish. */
  async onModuleDestroy(): Promise<void> {
    this.stopListening?.();
    this.stopListening = null;
    await this.idle();
  }

  /** An activity row was saved: check the brands it can have changed. */
  heard(event: TakeoverEvent): void {
    if (!TAKEOVER_TRIGGERS.has(event.action)) return;
    this.track(
      this.brandsOf(event).then((ids) => {
        for (const id of ids) this.schedule(id);
      }),
    );
  }

  /** Resolves once every check started so far has finished (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.pending.size) {
      await Promise.all(this.pending);
    }
  }

  /**
   * Works out the program members get in each country with a saved order and
   * writes the system's line where it changed since the last look.
   */
  async check(brandId: string): Promise<void> {
    const brand = (await this.brandModel
      .findById(brandId, '_id brand_name program_orders')
      .lean()) as unknown as OrderBrand | null;
    const countries = [
      ...new Set(
        (brand?.program_orders ?? [])
          .map((entry) => entry?.country)
          .filter((c): c is string => typeof c === 'string' && !!c),
      ),
    ];
    if (!brand || !countries.length) return;

    const offers = (await this.offerModel
      .find({ brand_id: brand._id }, TAKEOVER_OFFER_FIELDS)
      .lean()) as unknown as TakeoverOffer[];
    const views = offers.map((offer) => programmeView(offer));
    const hiddenWhy = new Map(
      offers.map((offer) => [String(offer._id), offer.partner_hidden_reason]),
    );
    const idOf = new Map(offers.map((offer) => [String(offer._id), offer._id]));

    for (const country of countries) {
      const saved = savedOrderFor(brand.program_orders, country);
      if (!saved) continue;
      const here = serving(views, country);
      const byId = new Map(here.map((v) => [v.offer_id, v]));
      const order = countryOrder(here, saved.offer_ids ?? [], null);
      const inUse = programInUse(order, byId);
      const known = saved.in_use_offer_id !== undefined;
      const previous = saved.in_use_offer_id
        ? String(saved.in_use_offer_id)
        : null;
      if (known && previous === inUse) continue;

      const moved = await this.brandModel.updateOne(
        { _id: brand._id },
        {
          $set: {
            'program_orders.$[o].in_use_offer_id': inUse
              ? idOf.get(inUse)!
              : null,
          },
        },
        {
          arrayFilters: [
            {
              'o.country': country,
              'o.set_at': saved.set_at ?? null,
              'o.in_use_offer_id': known
                ? (saved.in_use_offer_id ?? null)
                : { $exists: false },
            },
          ],
        },
      );
      // An order saved before the snapshot gets one quietly; a takeover
      // another process already wrote gets no second line.
      if (!known || !moved?.modifiedCount) continue;

      const reason = reasonFor(
        order,
        previous,
        inUse,
        byId,
        previous ? hiddenWhy.get(previous) : undefined,
      );
      const nameOf = (id: string | null) =>
        id ? (views.find((v) => v.offer_id === id)?.name ?? null) : null;
      const place = (id: string | null) => {
        const at = id ? order.indexOf(id) : -1;
        return at >= 0 ? at : null;
      };
      try {
        await this.activity.append({
          actor_type: 'system',
          actor_id: SYSTEM_ACTOR.id,
          actor_label: SYSTEM_ACTOR.label,
          action: TAKEOVER_ACTION,
          entity_type: 'brand',
          entity_id: String(brand._id),
          summary: takeoverSummary({
            country,
            previous: nameOf(previous),
            next: nameOf(inUse),
            nextPlace: place(inUse),
            reason,
          }),
          metadata: {
            ...activityGeoMetadata([country], HQ_ACCESS),
            brand_id: String(brand._id),
            subject_ids: [String(brand._id)],
            country,
            reason,
            offer_id: inUse,
            place: place(inUse),
            previous_offer_id: previous,
            previous_place: place(previous),
          },
        });
      } catch (error) {
        this.logger.error(
          `Takeover line not saved for brand ${String(brand._id)} in ${country}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  /** The brands an activity row is about. */
  private async brandsOf(event: TakeoverEvent): Promise<string[]> {
    const ids = new Set<string>();
    if (event.entity_type === 'brand' && event.entity_id) {
      ids.add(String(event.entity_id));
    }
    const brandId = event.metadata?.brand_id;
    if (brandId) ids.add(String(brandId));
    const offerId = event.entity_id;
    if (
      !ids.size &&
      event.entity_type === 'offer' &&
      offerId &&
      Types.ObjectId.isValid(offerId)
    ) {
      const offer = (await this.offerModel
        .findById(offerId, 'brand_id')
        .lean()) as { brand_id?: unknown } | null;
      if (offer?.brand_id) {
        ids.add(String(offer.brand_id));
      } else {
        // Deleted: the brands whose order still names it.
        const brands = (await this.brandModel
          .find(
            { 'program_orders.offer_ids': new Types.ObjectId(offerId) },
            '_id',
          )
          .lean()) as unknown as Array<{ _id: unknown }>;
        for (const brand of brands) ids.add(String(brand._id));
      }
    }
    return [...ids].filter((id) => Types.ObjectId.isValid(id));
  }

  /** One check per brand at a time; a burst of rows asks for one more. */
  private schedule(brandId: string): void {
    const running = this.running.get(brandId);
    if (running) {
      running.again = true;
      return;
    }
    const state = { again: false };
    this.running.set(brandId, state);
    this.track(
      (async () => {
        try {
          do {
            state.again = false;
            await this.check(brandId);
          } while (state.again);
        } finally {
          this.running.delete(brandId);
        }
      })(),
    );
  }

  private track(work: Promise<void>): void {
    const tracked: Promise<void> = work
      .catch((error: unknown) => {
        this.logger.error(
          `Program takeover check failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      })
      .finally(() => {
        this.pending.delete(tracked);
      });
    this.pending.add(tracked);
  }
}
