/**
 * #3883: once a day the system sets the Primary (the main link) of every
 * brand-country that has two or more live partner links and nobody has chosen
 * one for. Owner decision (22 Oct 2026): the #2879 pick rules are correct and
 * the system should apply them on its own; "Make main link" stays the admin's
 * manual action. The rule and its limits (one partner only, a choice already
 * made stays) are `autoPickMainLink`; the save is `autoPickMainLinks`.
 *
 * 05:30 Asia/Bangkok, after the 05:00 multi-link rate refresh has saved fresh
 * rates (when `MULTI_LINK_RATE_REFRESH_ENABLED=1`) and before the 06:00 report.
 * The timezone is pinned: containers run UTC.
 *
 * Two gates: `CRON_ENABLED` picks the single owning stack (the worker), and
 * `MAIN_LINK_AUTO_PICK_ENABLED` is fail-closed: only the literal `dry-run`
 * logs what it would pick without saving, and only the literal `1` saves.
 * Read on every tick, so changing it needs no code deploy. Never throws.
 */
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import mongoose, { Model } from 'mongoose';

import {
  MULTI_LINK_PARTNER_SOURCES,
  multiLinkBrands,
  type MultiLinkCandidate,
} from 'src/affiliate/multi-link-brands';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';

import type { AutoPickSkip } from './link-suggestion.util';
import { BrandPagesService } from './brand-pages.service';

const MAIN_LINK_AUTO_PICK_ENV = 'MAIN_LINK_AUTO_PICK_ENABLED';

export type MainLinkAutoPickMode = 'off' | 'dry-run' | 'apply';

/**
 * Fail-closed. Only the literal `dry-run` reports without saving; only the
 * literal `1` saves. Unset, `0`, `true` and any other value keep it off.
 */
export function mainLinkAutoPickMode(
  raw: string | undefined = process.env[MAIN_LINK_AUTO_PICK_ENV],
): MainLinkAutoPickMode {
  if (raw === 'dry-run') return 'dry-run';
  if (raw === '1') return 'apply';
  return 'off';
}

/** The fields `multiLinkBrands` reads to find the brand-countries. */
const CANDIDATE_FIELDS =
  '_id brand_id source offer_name offer_name_display countries countries_iso is_global disabled status partner_availability cashback_allowed';

export type MainLinkAutoPickReport = {
  mode: Exclude<MainLinkAutoPickMode, 'off'>;
  /** Brands with a country to check. */
  brands: number;
  /** Brand-countries with two or more live partner links. */
  countries: number;
  /** Saved picks (apply), or the picks it would save (dry-run). */
  picked: Array<{
    brand_id: string;
    country: string;
    offer_id: string;
    reason: string;
  }>;
  /** Countries left as they are, by why; `changed_meanwhile` lost a race. */
  skipped: Partial<Record<AutoPickSkip | 'changed_meanwhile', number>>;
  /** Brands whose check failed (logged), so the rest still ran. */
  failed: string[];
};

@Injectable()
export class MainLinkAutoPickCron {
  private readonly logger = new Logger(MainLinkAutoPickCron.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly brandPages: BrandPagesService,
  ) {}

  @Cron('0 30 5 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    const mode = mainLinkAutoPickMode();
    if (mode === 'off') return;
    try {
      await this.pickAll(mode);
    } catch (error) {
      this.logger.error(
        'Main link auto-pick cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Checks every brand-country with a choice to make, one brand at a time. */
  async pickAll(
    mode: Exclude<MainLinkAutoPickMode, 'off'>,
    now = new Date(),
  ): Promise<MainLinkAutoPickReport> {
    const candidates = (await this.offerModel
      .find(
        {
          ...ACTIVE_OFFER_FILTER,
          source: mongoose.trusted({ $in: [...MULTI_LINK_PARTNER_SOURCES] }),
          brand_id: mongoose.trusted({ $ne: null }),
        },
        CANDIDATE_FIELDS,
      )
      .lean()) as unknown as MultiLinkCandidate[];
    const countriesByBrand = new Map<string, string[]>();
    for (const pair of multiLinkBrands(candidates)) {
      countriesByBrand.set(pair.brand_id, [
        ...(countriesByBrand.get(pair.brand_id) ?? []),
        pair.country,
      ]);
    }

    const report: MainLinkAutoPickReport = {
      mode,
      brands: countriesByBrand.size,
      countries: [...countriesByBrand.values()].flat().length,
      picked: [],
      skipped: {},
      failed: [],
    };
    const skip = (why: AutoPickSkip | 'changed_meanwhile') => {
      report.skipped[why] = (report.skipped[why] ?? 0) + 1;
    };
    for (const [brandId, countries] of countriesByBrand) {
      try {
        const results = await this.brandPages.autoPickMainLinks(
          brandId,
          countries,
          { apply: mode === 'apply', now },
        );
        for (const result of results) {
          if (result.skipped !== null) skip(result.skipped);
          else if (mode === 'apply' && !result.applied) {
            skip('changed_meanwhile');
          } else {
            report.picked.push({
              brand_id: brandId,
              country: result.country,
              offer_id: result.offer_id,
              reason: result.reason,
            });
          }
        }
      } catch (error) {
        report.failed.push(brandId);
        this.logger.error(
          `Main link auto-pick failed for brand ${brandId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    // Counts and ids only: no member data.
    const key = mode === 'apply' ? 'picked' : 'would_pick';
    const skipped = Object.entries(report.skipped)
      .map(([why, n]) => `${why}=${n}`)
      .join(' ');
    this.logger.log(
      `Main link auto-pick (${mode}): brands=${report.brands} countries=${report.countries} ${key}=${report.picked.length}${skipped ? ` ${skipped}` : ''} failed=${report.failed.length}`,
    );
    if (report.picked.length) {
      this.logger.log(
        `Main link auto-pick (${mode}) ${key}: ${report.picked
          .map((p) => `${p.brand_id}:${p.country}:${p.offer_id}`)
          .join(' ')}`,
      );
    }
    return report;
  }
}
