import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
  ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE,
  ADMIN_V2_BRAND_PARTNERS,
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  type AdminV2BrandMatchCountry,
  type AdminV2BrandMatchReason,
  type AdminV2BrandMatchRequest,
  type AdminV2BrandMatchResponse,
} from '@gogocash/contracts';
import { Brand } from 'src/brand/schemas/brand.schema';
import { parsePartnerProgrammeName } from 'src/offer/offer-display-name';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  brandCountries,
  isWorldwideLink,
  linkCountries,
  partnerLabel,
  serving,
  type LinkReach,
  type ProgrammeOffer,
} from '../brand-pages/brand-page.util';
import {
  brandIsReadable,
  isHqCountrySet,
  tokensFromOffer,
  type AdminCountrySet,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  brandNameKey,
  brandNameLookupPattern,
  matchReason,
  nameRelation,
  programWebsites,
  rankCountryCandidates,
  typedWebsiteHosts,
  type CountryCandidateInput,
} from './brand-match.rule';

/**
 * Most brands one request reads. The read is narrowed to names that start
 * with the letters of the compared name's first word, so 50 is far above
 * any real set; the rule then keeps only the brands it matches.
 */
export const BRAND_MATCH_BRAND_READ_LIMIT = 50;

/** The campaign row: identity, brand, the partner's name, countries, website. */
const CAMPAIGN_FIELDS =
  'source offer_id brand_id offer_name partner_display_name countries countries_iso is_global merchant_domains preview_url';
const BRAND_FIELDS =
  'brand_name logo is_global default_country disabled switched_off';
const PROGRAM_FIELDS =
  'brand_id source countries countries_iso is_global merchant_domains preview_url';

type StoredRow = Record<string, unknown>;

type BrandRow = {
  _id: unknown;
  brand_name?: unknown;
  logo?: unknown;
  is_global?: unknown;
  default_country?: unknown;
  disabled?: unknown;
  switched_off?: unknown;
};

/** One of our brands the rule matched, with what each country needs. */
type MatchedBrand = {
  id: string;
  name: string;
  logo: string;
  reason: AdminV2BrandMatchReason;
  switchedOff: boolean;
  programs: Array<LinkReach & { source: unknown }>;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function inABrand(row: StoredRow): boolean {
  return row.brand_id !== undefined && row.brand_id !== null;
}

/**
 * #3981: DELETE /brand/:id switches the brand off and keeps no switch-off
 * record; a brand that is only switched off keeps one (slice A's rule).
 */
function isDeletedBrand(brand: BrandRow): boolean {
  return brand.disabled === true && !brand.switched_off;
}

function inMarkets(country: string, countrySet: AdminCountrySet): boolean {
  return isHqCountrySet(countrySet) || countrySet.includes(country);
}

function reachOf(row: StoredRow): LinkReach {
  const link = row as ProgrammeOffer;
  return {
    countries: linkCountries(link),
    is_worldwide: isWorldwideLink(link),
  };
}

/** Partner labels, each once, in the partner list's order (others A to Z). */
function partnerLabels(sources: readonly unknown[]): string[] {
  const order: readonly string[] = ADMIN_V2_BRAND_PARTNERS.map(partnerLabel);
  const labels = [...new Set(sources.map(partnerLabel))];
  const rank = (label: string) => {
    const index = order.indexOf(label);
    return index < 0 ? order.length : index;
  };
  return labels.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * #5486 slice B: the brand match per country (board 4B) and the Create new
 * duplicate check (4E, 4F). Read only. The rule is in `brand-match.rule.ts`;
 * this reads the campaign, our candidate brands and their programs, and
 * keeps to the admin's markets.
 */
@Injectable()
export class BrandMatchService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {}

  async match(
    input: AdminV2BrandMatchRequest,
    access: AdminGeoAccess,
  ): Promise<AdminV2BrandMatchResponse> {
    let typedWebsites: string[] | null = null;
    if (input.websites !== undefined) {
      typedWebsites = typedWebsiteHosts(input.websites);
      if (!typedWebsites) {
        throw new BadRequestException(ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE);
      }
    }

    const rows = await this.campaignRows(input);
    if (rows.length === 0) {
      return {
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      };
    }
    // A program of one of our brands already holds this campaign (Find's
    // board 4D). Nothing of ours is read from it: Attach writes our brand's
    // name and countries over the synced row.
    if (rows.some(inABrand)) {
      return {
        status: 'already_added',
        message: ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
      };
    }
    const campaign = rows[0];

    const name = parsePartnerProgrammeName(
      input.name ??
        (text(campaign.partner_display_name) || text(campaign.offer_name)),
    ).name;
    const websites = typedWebsites ?? programWebsites(campaign);
    const countries = brandCountries([reachOf(campaign)]);
    const visible = countries.filter((c) => inMarkets(c, access.countrySet));

    const key = brandNameKey(name);
    const brands =
      visible.length > 0 && key
        ? await this.matchingBrands(key, websites, access.countrySet)
        : [];

    return {
      status: 'matched',
      from: { name, websites, countries },
      countries: countries.map((country): AdminV2BrandMatchCountry => {
        if (!inMarkets(country, access.countrySet)) {
          return { country, in_your_markets: false };
        }
        return {
          country,
          in_your_markets: true,
          candidates: rankCountryCandidates(
            country,
            brands.map((brand) => this.inCountry(brand, country)),
          ),
        };
      }),
    };
  }

  /**
   * The partner's synced rows with this campaign id, oldest first: one by
   * the unique `{ source, offer_id }` index, or two for Involve when a
   * legacy row has no source (Find reads Involve the same way). Sorted here,
   * not in the query, so the planner has no reason to walk the `_id` index.
   */
  private async campaignRows(
    input: AdminV2BrandMatchRequest,
  ): Promise<StoredRow[]> {
    const source =
      input.partner === 'involve' ? { $in: ['involve', null] } : input.partner;
    const rows = (await this.offerModel
      .find({ source, offer_id: Number(input.campaign_id) } as Record<
        string,
        unknown
      >)
      .select(CAMPAIGN_FIELDS)
      .limit(2)
      .lean()
      .exec()) as unknown as StoredRow[];
    return [...rows].sort((a, b) =>
      String(a._id) < String(b._id)
        ? -1
        : String(a._id) > String(b._id)
          ? 1
          : 0,
    );
  }

  /**
   * Our brands the rule matches and the admin's markets may read, with
   * their programs.
   *
   * The brand read is an anchored, case-insensitive pattern on `brand_name`
   * over the `{ disabled, brand_name }` index (the Brands list search reads
   * the same index): it scans index keys and fetches only brands whose name
   * starts with the letters of the compared name's first word. A deleted
   * brand is left out in the query; a switched-off one is kept. Accents on
   * our stored name are not folded by the database, so "Café" is not read
   * for "Cafe" (the rule would match it).
   */
  private async matchingBrands(
    key: string,
    websites: readonly string[],
    countrySet: AdminCountrySet,
  ): Promise<MatchedBrand[]> {
    const pattern = brandNameLookupPattern(key);
    if (!pattern) return [];
    const read = (await this.brandModel
      .find({
        brand_name: { $regex: pattern, $options: 'i' },
        $or: [
          { disabled: false },
          { disabled: true, switched_off: { $type: 'object' } },
        ],
      } as Record<string, unknown>)
      .select(BRAND_FIELDS)
      .sort({ brand_name: 1 })
      .limit(BRAND_MATCH_BRAND_READ_LIMIT)
      .lean()
      .exec()) as unknown as BrandRow[];

    const named = read
      .filter((brand) => !isDeletedBrand(brand))
      .map((brand) => ({
        brand,
        relation: nameRelation(key, brandNameKey(brand.brand_name)),
      }))
      .filter((entry) => entry.relation !== null);
    if (named.length === 0) return [];

    const programs = (await this.offerModel
      .find({
        brand_id: { $in: named.map((entry) => entry.brand._id) },
      } as Record<string, unknown>)
      .select(PROGRAM_FIELDS)
      .lean()
      .exec()) as unknown as StoredRow[];
    const byBrand = new Map<string, StoredRow[]>();
    for (const program of programs) {
      const id = String(program.brand_id);
      byBrand.set(id, [...(byBrand.get(id) ?? []), program]);
    }

    const matched: MatchedBrand[] = [];
    for (const { brand, relation } of named) {
      const id = String(brand._id);
      const own = byBrand.get(id) ?? [];
      const readable = brandIsReadable({
        isGlobal: brand.is_global === true,
        defaultCountry: text(brand.default_country) || undefined,
        variantTokens: own.flatMap((row) =>
          tokensFromOffer(row as ProgrammeOffer),
        ),
        countrySet,
      });
      if (!readable) continue;
      const reason = matchReason(
        relation,
        websites,
        own.flatMap((row) => programWebsites(row)),
      );
      if (!reason) continue;
      matched.push({
        id,
        name: text(brand.brand_name),
        logo: text(brand.logo),
        reason,
        switchedOff: brand.disabled === true,
        programs: own.map((row) => ({ ...reachOf(row), source: row.source })),
      });
    }
    return matched;
  }

  private inCountry(
    brand: MatchedBrand,
    country: string,
  ): CountryCandidateInput {
    const here = serving(brand.programs, country);
    return {
      brand_id: brand.id,
      name: brand.name,
      logo: brand.logo,
      reason: brand.reason,
      programs_in_country: here.length,
      partners_in_country: partnerLabels(here.map((program) => program.source)),
      switched_off: brand.switchedOff,
    };
  }
}
