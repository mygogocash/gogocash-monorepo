import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import {
  buildIso3166CountrySeed,
  COUNTRY_ALREADY_EXISTS_MESSAGE,
  SEEDED_COUNTRIES,
  isCountryFeeLane,
  isCountryLocaleId,
  isCountryPayoutRail,
  parseIso2,
  ADMIN_V2_OTHER_COUNTRIES_REGION,
  type AdminV2CountriesWithRegionsResponse,
  type CountryRecord,
} from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  SEA_ADMIN_REGION,
  type AdminRegionRecord,
} from '../admin/scope/admin-geo-scope';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { CreateCountryDto } from './dto/create-country.dto';
import { CountryEntry, type CountryDocument } from './schemas/country.schema';

export const COUNTRY_SEED_ACTOR = 'seed:countries';

export type CountryView = CountryRecord & {
  updated_at?: Date;
  updated_by?: string;
};

@Injectable()
export class CountriesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CountriesService.name);

  constructor(
    @InjectModel(CountryEntry.name)
    private readonly entryModel: Model<CountryDocument>,
    @InjectModel(AdminRegion.name)
    private readonly regionModel: Model<AdminRegion>,
    private readonly activity: AdminActivityService,
  ) {}

  async assertRegistered(iso2: string): Promise<string> {
    const code = parseIso2(iso2);
    if (!code) {
      throw new BadRequestException('iso2 must be a two-letter country code.');
    }
    const { countries } = await this.list();
    if (!countries.some((country) => country.iso2 === code)) {
      throw new BadRequestException(
        `Unknown country ${code}. Create it in Markets first.`,
      );
    }
    return code;
  }

  /** Live registry ISO-2 codes for CMS accept gates (banner / popup). */
  async listIso2Codes(): Promise<readonly string[]> {
    const { countries } = await this.list();
    return countries.map((country) => country.iso2);
  }

  onApplicationBootstrap(): void {
    void this.seedCompiledCountries();
  }

  /**
   * Insert every ISO-3166 identity row that is still absent. One `bulkWrite` of
   * `$setOnInsert` upserts so boot is a single round trip and an operator rename
   * is not undone. Does not launch accounts or unpause payouts.
   */
  async seedCompiledCountries(): Promise<void> {
    try {
      const updatedAt = new Date();
      const seed = buildIso3166CountrySeed();
      await this.entryModel.bulkWrite(
        seed.map((country) => ({
          updateOne: {
            filter: { iso2: country.iso2 },
            update: mongoose.trusted({
              $setOnInsert: {
                ...country,
                updated_at: updatedAt,
                updated_by: COUNTRY_SEED_ACTOR,
              },
            }),
            upsert: true,
          },
        })),
        { ordered: false },
      );
      this.logger.log(`countries_seed_ready count=${seed.length}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`countries_seed_skipped: ${message}`);
    }
  }

  async list(): Promise<{ countries: CountryView[] }> {
    const rows = (await this.entryModel
      .find()
      .sort({ iso2: 1 })
      .lean()
      .exec()) as Array<
      CountryRecord & { updated_at?: Date; updated_by?: string }
    >;
    if (rows.length === 0) {
      return {
        countries: SEEDED_COUNTRIES.map((country) => ({ ...country })),
      };
    }
    return {
      countries: rows.map((row) => ({
        iso2: String(row.iso2),
        name: String(row.name),
        timezone: String(row.timezone),
        locale_ids: Array.isArray(row.locale_ids)
          ? row.locale_ids.filter(isCountryLocaleId)
          : [],
        payout_rails: Array.isArray(row.payout_rails)
          ? row.payout_rails.filter(isCountryPayoutRail)
          : [],
        fee_lane: isCountryFeeLane(row.fee_lane) ? row.fee_lane : 'USD',
        updated_at: row.updated_at instanceof Date ? row.updated_at : undefined,
        updated_by:
          typeof row.updated_by === 'string' ? row.updated_by : undefined,
      })),
    };
  }

  /**
   * #4365 (BE-26): `GET /admin/countries-with-regions`, every country the
   * brand country picker shows, grouped by the admin regions. A region lists
   * the registry countries it names, in its own order, with the registry's
   * name; a code the registry does not hold, a repeat and a region left
   * empty are dropped. A registry country no region names is listed last
   * under Other countries, by name: a brand can hold any registry code (the
   * backfill and `PUT /brand/:id/countries` take one), so the picker must be
   * able to show every one.
   */
  async listWithRegions(
    regions: readonly AdminRegionRecord[],
  ): Promise<AdminV2CountriesWithRegionsResponse> {
    const { countries } = await this.list();
    const names = new Map(
      countries.map((country) => [country.iso2, country.name]),
    );
    const named = new Set<string>();
    const grouped = regions.flatMap((region) => {
      const seen = new Set<string>();
      const listed = region.countryCodes.flatMap((raw) => {
        const iso2 = String(raw).trim().toUpperCase();
        const name = names.get(iso2);
        if (name === undefined || seen.has(iso2)) return [];
        seen.add(iso2);
        named.add(iso2);
        return [{ iso2, name }];
      });
      return listed.length > 0
        ? [{ slug: region.slug, label: region.label, countries: listed }]
        : [];
    });
    const other = [...names]
      .filter(([iso2]) => !named.has(iso2))
      .map(([iso2, name]) => ({ iso2, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    return {
      regions:
        other.length > 0
          ? [
              ...grouped,
              { ...ADMIN_V2_OTHER_COUNTRIES_REGION, countries: other },
            ]
          : grouped,
    };
  }

  /**
   * What `GET /countries` (no login) may carry: the `CountryRecord` fields the
   * app reads. `updated_by` (the admin id of the last editor) and
   * `updated_at` stay on the admin list, `GET /admin/countries`.
   */
  async listPublic(): Promise<{ countries: CountryRecord[] }> {
    const { countries } = await this.list();
    return {
      countries: countries.map((country) => ({
        iso2: country.iso2,
        name: country.name,
        timezone: country.timezone,
        locale_ids: country.locale_ids,
        payout_rails: country.payout_rails,
        fee_lane: country.fee_lane,
      })),
    };
  }

  async create(
    dto: CreateCountryDto,
    actor: AdminActor,
  ): Promise<{ countries: CountryView[] }> {
    const iso2 = parseIso2(dto.iso2);
    if (!iso2) {
      throw new ConflictException('iso2 must be a two-letter country code.');
    }
    const existing = await this.entryModel.findOne({ iso2 }).lean().exec();
    if (existing) {
      throw new ConflictException(COUNTRY_ALREADY_EXISTS_MESSAGE);
    }

    const updatedAt = new Date();
    try {
      await this.entryModel.create({
        iso2,
        name: dto.name.trim(),
        timezone: dto.timezone.trim(),
        locale_ids: dto.locale_ids,
        payout_rails: dto.payout_rails,
        fee_lane: dto.fee_lane,
        updated_at: updatedAt,
        updated_by: actor.id,
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 11000
      ) {
        throw new ConflictException(COUNTRY_ALREADY_EXISTS_MESSAGE);
      }
      throw error;
    }

    await this.regionModel
      .updateOne(
        { slug: SEA_ADMIN_REGION.slug },
        { $addToSet: { countryCodes: iso2 } },
      )
      .exec();

    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'country.created',
      entity_type: 'countries',
      entity_id: iso2,
      summary: `Created country ${iso2} (${dto.name.trim()})`,
      metadata: { iso2, fee_lane: dto.fee_lane },
    });

    return this.list();
  }
}
