import { Injectable } from '@nestjs/common';

import { TRACKING_TAP_COLLECTION } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { bangkokDayKey } from 'src/tracking-tap/tracking-tap-drop-count';

import {
  TapReportsPort,
  type FailedTapBucket,
  type TapReportOfferName,
} from './tap-reports.port';

/**
 * Failed "Shop now" taps for the daily ops report (#2878, section 3).
 *
 * The tap record is #2873's append-only `tracking_taps` collection (#3706).
 * This file reads it through `TapReportsPort` (#6401 Part 6), whose MongoDB
 * adapter reads it BY COLLECTION NAME through the Offer model's connection
 * and does not register the TrackingTap model or import TrackingTapModule, so
 * OpsAlertModule's wiring stays free of it:
 *  - Until tap recording has rows from before the end of the reported day,
 *    the reader answers `available: false`. The email then says "Not
 *    available yet" instead of a zero it cannot know.
 *  - Once it has, the section fills in on its own. No rewiring.
 *
 * Fields read (from the `TrackingTap` schema): `occurred_at`, `result`
 * ('success' | 'failure'), `partner`, `offer_id` (the partner's numeric offer
 * id), `shop_id` (Xtra shop), `countries`, `failure_code`. `user_id` is NEVER
 * read: the email carries counts and shop names only (PDPA, the same rule as
 * the stuck-mint alert). The query is served by
 * `tracking_tap_result_time_v1` (`{ result, occurred_at }`), which
 * `npm run migrate:tracking-tap-indexes` creates.
 *
 * #3109 — it also reads how many taps were NOT recorded on the day because
 * the tap writer was saturated (`tracking_tap_drop_counts`, one count per
 * Bangkok day, read by its `_id`). A day with no document dropped none.
 */
export const FAILED_TAPS_READER = 'FAILED_TAPS_READER';

/** The tap record's collection, from its schema so the two cannot drift. */
export const TRACKING_TAPS_COLLECTION = TRACKING_TAP_COLLECTION;

export interface FailedTapGroup {
  /** Shop (offer) display name. */
  readonly shop: string;
  /** Partner, as the offer `source`: involve, optimise, accesstrade, ... */
  readonly source: string;
  /** ISO country codes, comma-joined, or empty when the tap had none. */
  readonly country: string;
  readonly failed: number;
  /** Most common failure, in plain words. */
  readonly topReason?: string;
}

export type FailedTapsReport =
  | { readonly available: false }
  | {
      readonly available: true;
      readonly total: number;
      readonly groups: readonly FailedTapGroup[];
    };

export interface FailedTapsReader {
  failedTaps(window: { from: Date; to: Date }): Promise<FailedTapsReport>;
  /** #3109 — taps not recorded on the Bangkok day that starts at `dayStart`. */
  droppedTaps(dayStart: Date): Promise<number>;
}

/** `OFFER_NOT_AVAILABLE` -> "Offer not available". */
function plainReason(code?: string | null): string | undefined {
  const words = String(code ?? '')
    .trim()
    .replace(/[_\s]+/g, ' ')
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : undefined;
}

function topReason(codes: FailedTapBucket['codes']): string | undefined {
  const best = [...codes]
    .filter((c) => plainReason(c.code))
    .sort((a, b) => b.n - a.n)[0];
  return best ? plainReason(best.code) : undefined;
}

@Injectable()
export class TrackingTapsFailedTapsReader implements FailedTapsReader {
  constructor(private readonly taps: TapReportsPort) {}

  async failedTaps(window: {
    from: Date;
    to: Date;
  }): Promise<FailedTapsReport> {
    // "Recording existed during the day" = at least one tap, of any result,
    // before the day ended. Without this an absent collection reads as zero.
    if (!(await this.taps.hasTapBefore(window.to))) {
      return { available: false };
    }

    const buckets = await this.taps.failedTapBuckets(window.from, window.to);

    const names = await this.offerNames(buckets);
    const groups: FailedTapGroup[] = buckets.map((b) => {
      const source = String(b._id.partner ?? '').trim();
      const offerId = b._id.offer_id;
      const offer =
        typeof offerId === 'number'
          ? (names.get(`${source}:${offerId}`) ?? names.get(`*:${offerId}`))
          : undefined;
      const shop =
        String(offer?.offer_name_display || offer?.offer_name || '').trim() ||
        (b._id.shop_id ? `Xtra shop ${b._id.shop_id}` : '') ||
        (typeof offerId === 'number' ? `Offer ${offerId}` : 'Unknown shop');
      return {
        shop,
        source,
        country: (b._id.countries ?? []).filter(Boolean).join(', '),
        failed: b.failed,
        topReason: topReason(b.codes),
      };
    });

    return {
      available: true,
      total: groups.reduce((sum, g) => sum + g.failed, 0),
      groups,
    };
  }

  async droppedTaps(dayStart: Date): Promise<number> {
    const stored = await this.taps.droppedTapCount(bangkokDayKey(dayStart));
    const count = Number(stored ?? 0);
    return Number.isSafeInteger(count) && count > 0 ? count : 0;
  }

  /** Shop names for the partner offer ids in the buckets, one query. */
  private async offerNames(
    buckets: readonly FailedTapBucket[],
  ): Promise<Map<string, TapReportOfferName>> {
    const ids = [
      ...new Set(
        buckets
          .map((b) => b._id.offer_id)
          .filter((id): id is number => typeof id === 'number'),
      ),
    ];
    const map = new Map<string, TapReportOfferName>();
    if (ids.length === 0) return map;
    const offers = await this.taps.offerNames(ids);
    for (const o of offers) {
      map.set(`${String(o.source ?? '')}:${o.offer_id}`, o);
      if (!map.has(`*:${o.offer_id}`)) map.set(`*:${o.offer_id}`, o);
    }
    return map;
  }
}
